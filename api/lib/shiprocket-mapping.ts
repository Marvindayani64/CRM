import type { Order, OrderItem } from "@db/schema";
import type { ShiprocketOrderItem, ShiprocketOrderPayload } from "./shiprocket";

/**
 * CRM order → Shiprocket `orders/create/adhoc` payload.
 *
 * Kept separate from the HTTP client so the mapping can be unit-tested without
 * a network call. Nothing here invents data: every value comes from the order
 * that Shopify sync already stored, except the package dimensions, which the
 * CRM does not record and which come from configured defaults.
 *
 * `pickupLocation` is supplied by the caller from the *store's own* Shiprocket
 * integration — it is never read from a global setting.
 */

/** Shiprocket expects `YYYY-MM-DD HH:mm`, not an ISO-8601 string. */
export function formatOrderDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

/**
 * Shiprocket wants first and last name separately. Shopify gives one display
 * name, so it is split on the last space — "Priya Nair" → "Priya" / "Nair".
 * A single-word name keeps an empty last name rather than repeating the first.
 */
export function splitName(full: string): { first: string; last: string } {
  const trimmed = (full ?? "").trim().replace(/\s+/g, " ");
  if (!trimmed) return { first: "", last: "" };
  const cut = trimmed.lastIndexOf(" ");
  if (cut === -1) return { first: trimmed, last: "" };
  return { first: trimmed.slice(0, cut), last: trimmed.slice(cut + 1) };
}

/**
 * Shiprocket's `order_id` is the merchant's own reference and must be unique
 * within a Shiprocket account. Order numbers are only unique *per store* — two
 * connected Shopify stores can both have `#1001` — so the CRM's globally unique
 * id is appended. That also keeps the reference unambiguous if two stores ever
 * share one Shiprocket account.
 */
export function externalOrderId(order: Pick<Order, "id" | "orderNumber">): string {
  const readable = (order.orderNumber ?? "").replace(/^#/, "").trim();
  return readable ? `${readable}-${order.id}` : String(order.id);
}

/** Shiprocket accepts exactly "COD" or "Prepaid". */
export function paymentMethodFor(order: Pick<Order, "paymentStatus" | "paymentMethod">): "COD" | "Prepaid" {
  const cod = order.paymentStatus === "cod" || /cash|cod/i.test(order.paymentMethod ?? "");
  return cod ? "COD" : "Prepaid";
}

function toItems(items: OrderItem[]): ShiprocketOrderItem[] {
  return items.map((it) => ({
    name: it.productName,
    sku: it.sku,
    units: it.quantity,
    selling_price: it.price,
  }));
}

export type PackageDefaults = {
  length: number;
  breadth: number;
  height: number;
  weight: number;
};

export function buildShiprocketOrderPayload(
  order: Order,
  items: OrderItem[],
  opts: { pickupLocation: string; pkg: PackageDefaults },
): ShiprocketOrderPayload {
  const { first, last } = splitName(order.customerName);
  const country = order.country?.trim() || "India";

  return {
    order_id: externalOrderId(order),
    order_date: formatOrderDate(order.orderDate),
    // Belongs to the store's own Shiprocket account — see the caller.
    pickup_location: opts.pickupLocation,

    billing_customer_name: first,
    billing_last_name: last,
    billing_address: order.address1,
    billing_address_2: order.address2 ?? "",
    billing_city: order.city,
    billing_pincode: order.pincode,
    billing_state: order.state,
    billing_country: country,
    billing_email: order.customerEmail ?? "",
    billing_phone: order.customerPhone,

    // The CRM stores one address per order — Shopify's shipping address — so
    // billing and shipping are by definition the same consignee here.
    shipping_is_billing: true,
    shipping_customer_name: first,
    shipping_last_name: last,
    shipping_address: order.address1,
    shipping_address_2: order.address2 ?? "",
    shipping_city: order.city,
    shipping_pincode: order.pincode,
    shipping_state: order.state,
    shipping_country: country,
    shipping_email: order.customerEmail ?? "",
    shipping_phone: order.customerPhone,

    order_items: toItems(items),
    payment_method: paymentMethodFor(order),
    sub_total: order.totalAmount,

    // The CRM has no per-product weight or dimensions, so every parcel is
    // declared with the configured default package. Replace with real values
    // once product dimensions are captured.
    length: opts.pkg.length,
    breadth: opts.pkg.breadth,
    height: opts.pkg.height,
    weight: opts.pkg.weight,
  };
}
