import type { ShopifyLineItem, ShopifyOrderNode } from "./shopify";
import type { OrderStatus, PaymentStatus, RefundStatus } from "@db/schema";

/**
 * Translation from a Shopify order into the CRM's existing `orders` /
 * `order_items` shape. Nothing here writes to the database — see
 * `api/queries/shopifySync.ts` for that — so the mapping stays testable and
 * the field-by-field decisions are all visible in one place.
 */

/** `gid://shopify/Order/12345` → `12345`. Falls back to the raw gid. */
export function gidToId(gid: string): string {
  const tail = gid.split("/").pop();
  return tail && /^\d+$/.test(tail) ? tail : gid;
}

/** Shopify money arrives as a decimal string; the CRM stores whole units. */
function money(amount: string | null | undefined): number {
  const n = Number.parseFloat(amount ?? "0");
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function clamp(value: string | null | undefined, max: number, fallback = ""): string {
  const v = (value ?? "").trim();
  return (v || fallback).slice(0, max);
}

/** COD is a gateway name in Shopify, not a financial status. */
function isCashOnDelivery(gateways: string[] | null): boolean {
  return (gateways ?? []).some((g) => /cash[\s_-]*on[\s_-]*delivery|(^|\W)cod(\W|$)/i.test(g));
}

export function mapPaymentStatus(node: ShopifyOrderNode): PaymentStatus {
  if (isCashOnDelivery(node.paymentGatewayNames)) return "cod";
  switch (node.displayFinancialStatus) {
    case "PAID":
    case "PARTIALLY_REFUNDED":
    case "REFUNDED":
      return "paid";
    default:
      return "pending";
  }
}

export function mapRefundStatus(node: ShopifyOrderNode): RefundStatus {
  switch (node.displayFinancialStatus) {
    case "REFUNDED":
      return "processed";
    case "PARTIALLY_REFUNDED":
      return "pending";
    default:
      return "none";
  }
}

/**
 * The CRM status a *newly imported* order starts at.
 *
 * Deliberately coarse: past the import, `status` is owned by the CRM pipeline
 * (assign → ship → manifest → scan → close), so a later sync must not reset it.
 * `shopifyOwnedStatus` below is what an update is allowed to change.
 */
export function mapInitialStatus(node: ShopifyOrderNode): OrderStatus {
  if (node.cancelledAt) return "cancelled";
  if (node.displayFulfillmentStatus === "FULFILLED") return "fulfilled";
  return "new";
}

/**
 * On re-sync, the only status transition Shopify may force is cancellation —
 * everything else is CRM-owned. Returns `null` when the status must be left
 * exactly as the CRM has it.
 */
export function shopifyOwnedStatus(
  node: ShopifyOrderNode,
  currentStatus: OrderStatus,
): OrderStatus | null {
  if (node.cancelledAt && currentStatus !== "cancelled") return "cancelled";
  return null;
}

/** Size/colour come from variant options, with the variant title as fallback. */
function variantOption(item: ShopifyLineItem, pattern: RegExp): string {
  const match = item.variant?.selectedOptions?.find((o) => pattern.test(o.name));
  if (match?.value) return match.value;
  return "";
}

export type MappedOrderItem = {
  productName: string;
  sku: string;
  size: string;
  color: string;
  quantity: number;
  price: number;
  imageUrl: string | null;
};

export function mapLineItems(node: ShopifyOrderNode): MappedOrderItem[] {
  const items = node.lineItems?.nodes ?? [];
  return items.map((it) => {
    const size = variantOption(it, /size/i) || clamp(it.variantTitle, 16, "—");
    const color = variantOption(it, /colou?r/i) || "—";
    return {
      productName: clamp(it.title, 255, "Untitled product"),
      sku: clamp(it.sku, 64, gidToId(it.id)),
      size: clamp(size, 16, "—"),
      color: clamp(color, 64, "—"),
      quantity: Math.max(1, Math.trunc(it.quantity ?? 1)),
      price: money(it.originalUnitPriceSet?.shopMoney?.amount),
      imageUrl: it.image?.url ? it.image.url.slice(0, 512) : null,
    };
  });
}

/** The fields Shiprocket needs before an order can actually be shipped. */
export const SHIPPING_REQUIRED_FIELDS = [
  "customerName",
  "customerPhone",
  "address1",
  "city",
  "state",
  "pincode",
] as const;

export type ShippingField = (typeof SHIPPING_REQUIRED_FIELDS)[number];

/** Which shipping-critical fields are blank on this order. */
export function missingShippingFields(
  order: Pick<MappedOrder, ShippingField>,
): ShippingField[] {
  return SHIPPING_REQUIRED_FIELDS.filter((f) => !String(order[f] ?? "").trim());
}

export type MappedOrder = {
  /** Shopify's canonical global id, e.g. `gid://shopify/Order/9049351225650`. */
  shopifyGid: string;
  /** The numeric legacy id, kept for display and search. */
  shopifyOrderId: string;
  /** Shopify customer GID — the grouping key for repeat customers. */
  shopifyCustomerId: string | null;
  orderNumber: string;
  customerName: string;
  customerPhone: string;
  customerEmail: string | null;
  address1: string;
  address2: string | null;
  city: string;
  state: string;
  pincode: string;
  country: string;
  orderDate: Date;
  paymentMethod: string;
  paymentStatus: PaymentStatus;
  refundStatus: RefundStatus;
  totalAmount: number;
  currencyCode: string | null;
  shopifyFulfillmentStatus: string | null;
  cancelReason: string | null;
  cancelledAt: Date | null;
  fulfilledAt: Date | null;
  shopifyUpdatedAt: Date | null;
  /** False when any of `SHIPPING_REQUIRED_FIELDS` is blank. */
  addressComplete: boolean;
};

function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Map the Shopify-owned fields of an order.
 *
 * Missing values are preserved as empty strings — never substituted with
 * placeholders like "N/A". The order still imports; `addressComplete` records
 * that it cannot ship yet, and `orders.ship` enforces that.
 *
 * The **shipping address is the only source for address fields.** Shopify's
 * billing address is deliberately not used as a fallback: the CRM stores a
 * single address and hands it to the courier, so silently shipping to a billing
 * address could send the parcel to the wrong place. An order with only a
 * billing address imports as address-incomplete instead.
 */
export function mapOrder(node: ShopifyOrderNode): MappedOrder {
  const ship = node.shippingAddress;

  const customerName =
    node.customer?.displayName?.trim() ||
    [node.customer?.firstName, node.customer?.lastName].filter(Boolean).join(" ").trim() ||
    ship?.name?.trim() ||
    "";

  // Shopify exposes a phone at three levels; any of them is the customer's real
  // number. Billing phone is excluded for the same reason as billing address.
  const phone = node.phone || ship?.phone || node.customer?.phone || "";
  const gateways = node.paymentGatewayNames ?? [];

  const mapped = {
    shopifyGid: node.id,
    shopifyOrderId: gidToId(node.id),
    shopifyCustomerId: node.customer?.id ?? null,
    orderNumber: clamp(node.name, 32, gidToId(node.id)),
    customerName: clamp(customerName, 255),
    customerPhone: clamp(phone, 32),
    customerEmail: node.email || node.customer?.email || null,
    address1: clamp(ship?.address1, 255),
    address2: ship?.address2 ? clamp(ship.address2, 255) : null,
    city: clamp(ship?.city, 128),
    // `province` is the full name; `provinceCode` is the short code. Either is
    // a real value, so prefer the name and fall back to the code.
    state: clamp(ship?.province || ship?.provinceCode, 128),
    pincode: clamp(ship?.zip, 16),
    country: clamp(ship?.country, 64, "India"),
    orderDate: parseDate(node.createdAt) ?? new Date(),
    paymentMethod: clamp(gateways[0], 64, "unknown"),
    paymentStatus: mapPaymentStatus(node),
    refundStatus: mapRefundStatus(node),
    totalAmount: money(node.totalPriceSet?.shopMoney?.amount),
    currencyCode: clamp(node.currencyCode ?? node.totalPriceSet?.shopMoney?.currencyCode, 8) || null,
    shopifyFulfillmentStatus: clamp(node.displayFulfillmentStatus, 32) || null,
    cancelReason: node.cancelReason ? clamp(node.cancelReason, 255) : null,
    cancelledAt: parseDate(node.cancelledAt),
    fulfilledAt: node.displayFulfillmentStatus === "FULFILLED" ? parseDate(node.updatedAt) : null,
    shopifyUpdatedAt: parseDate(node.updatedAt),
    addressComplete: false, // replaced below once the fields are known
  };

  return { ...mapped, addressComplete: missingShippingFields(mapped).length === 0 };
}
