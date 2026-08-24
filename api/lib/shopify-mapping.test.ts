import { describe, expect, it } from "vitest";
import { isValidShopDomain, normalizeShopDomain, type ShopifyOrderNode } from "./shopify";
import {
  gidToId,
  mapInitialStatus,
  mapLineItems,
  mapOrder,
  mapPaymentStatus,
  mapRefundStatus,
  missingShippingFields,
  shopifyOwnedStatus,
} from "./shopify-mapping";

/**
 * These cover the translation from a Shopify Admin API order into the CRM's
 * model — the logic that decides what a real synced order looks like, and the
 * rule that a re-sync must not drag an order backwards through the pipeline.
 */

/** A representative order as the Admin API returns it. */
function order(overrides: Partial<ShopifyOrderNode> = {}): ShopifyOrderNode {
  return {
    id: "gid://shopify/Order/5123456789",
    name: "#1042",
    createdAt: "2026-08-01T10:30:00Z",
    updatedAt: "2026-08-02T11:00:00Z",
    cancelledAt: null,
    cancelReason: null,
    email: "meera@example.com",
    phone: "+919812345678",
    note: null,
    tags: ["vip"],
    currencyCode: "INR",
    displayFinancialStatus: "PAID",
    displayFulfillmentStatus: "UNFULFILLED",
    paymentGatewayNames: ["razorpay"],
    totalPriceSet: { shopMoney: { amount: "3999.00", currencyCode: "INR" } },
    customer: {
      id: "gid://shopify/Customer/77",
      displayName: "Meera Gupta",
      firstName: "Meera",
      lastName: "Gupta",
      email: "meera@example.com",
      phone: null,
    },
    shippingAddress: {
      name: "Meera Gupta",
      address1: "12 MG Road",
      address2: "Near City Mall",
      city: "Jaipur",
      province: "Rajasthan",
      provinceCode: "RJ",
      zip: "302011",
      country: "India",
      phone: "+919812345678",
    },
    billingAddress: null,
    lineItems: {
      nodes: [
        {
          id: "gid://shopify/LineItem/999",
          title: "Anarkali Salwar Suit Set",
          quantity: 2,
          sku: "SS-ANR-L-MAR",
          variantTitle: "L / Maroon",
          image: { url: "https://cdn.shopify.com/x.jpg" },
          originalUnitPriceSet: { shopMoney: { amount: "1999.50" } },
          variant: {
            id: "gid://shopify/ProductVariant/1",
            selectedOptions: [
              { name: "Size", value: "L" },
              { name: "Colour", value: "Maroon" },
            ],
          },
        },
      ],
    },
    ...overrides,
  };
}

describe("shop domain handling", () => {
  it("normalises the forms a user might paste", () => {
    expect(normalizeShopDomain("https://My-Store.myshopify.com/admin")).toBe("my-store.myshopify.com");
    expect(normalizeShopDomain("  my-store.myshopify.com/  ")).toBe("my-store.myshopify.com");
    expect(normalizeShopDomain("my-store")).toBe("my-store.myshopify.com");
  });

  it("only accepts permanent myshopify domains", () => {
    expect(isValidShopDomain("my-store.myshopify.com")).toBe(true);
    expect(isValidShopDomain("example.com")).toBe(false);
    expect(isValidShopDomain("not a domain")).toBe(false);
    expect(isValidShopDomain(".myshopify.com")).toBe(false);
  });
});

describe("gidToId", () => {
  it("extracts the numeric id from a gid", () => {
    expect(gidToId("gid://shopify/Order/5123456789")).toBe("5123456789");
  });
  it("falls back to the raw value when there is no numeric tail", () => {
    expect(gidToId("weird-value")).toBe("weird-value");
  });
});

describe("mapOrder", () => {
  it("maps a complete order onto the CRM fields", () => {
    const m = mapOrder(order());
    expect(m.shopifyOrderId).toBe("5123456789");
    expect(m.orderNumber).toBe("#1042");
    expect(m.customerName).toBe("Meera Gupta");
    expect(m.customerPhone).toBe("+919812345678");
    expect(m.customerEmail).toBe("meera@example.com");
    expect(m.address1).toBe("12 MG Road");
    expect(m.city).toBe("Jaipur");
    expect(m.state).toBe("Rajasthan");
    expect(m.pincode).toBe("302011");
    expect(m.country).toBe("India");
    expect(m.paymentMethod).toBe("razorpay");
    expect(m.orderDate.toISOString()).toBe("2026-08-01T10:30:00.000Z");
  });

  it("rounds Shopify's decimal money string to whole units", () => {
    expect(mapOrder(order()).totalAmount).toBe(3999);
    expect(
      mapOrder(order({ totalPriceSet: { shopMoney: { amount: "1249.60" } } })).totalAmount,
    ).toBe(1250);
  });

  it("never uses the billing address as the shipping address", () => {
    // The CRM stores one address and hands it to the courier. Substituting a
    // billing address could ship the parcel somewhere the customer never chose,
    // so such an order imports as incomplete instead.
    const m = mapOrder(
      order({
        shippingAddress: null,
        billingAddress: {
          name: "Billing Name",
          address1: "9 Park Street",
          address2: null,
          city: "Kolkata",
          province: "West Bengal",
          provinceCode: "WB",
          zip: "700016",
          country: "India",
          phone: "+919000000000",
        },
      }),
    );
    expect(m.address1).toBe("");
    expect(m.city).toBe("");
    expect(m.pincode).toBe("");
    expect(m.customerPhone).not.toBe("+919000000000");
    expect(m.addressComplete).toBe(false);
  });

  it("imports an order with no address rather than dropping it", () => {
    // orders.ship already refuses to ship an order missing address/phone, so
    // importing it is strictly better than silently discarding it.
    const m = mapOrder(order({ shippingAddress: null, billingAddress: null, phone: null, customer: null }));
    expect(m.address1).toBe("");
    expect(m.pincode).toBe("");
    expect(m.customerName).toBe("");
    expect(m.addressComplete).toBe(false);
  });

  it("keeps the real Shopify GID as the external identifier", () => {
    const m = mapOrder(order());
    expect(m.shopifyGid).toBe("gid://shopify/Order/5123456789");
    expect(m.shopifyOrderId).toBe("5123456789");
  });
});

describe("payment and refund mapping", () => {
  it("detects cash on delivery from the gateway name", () => {
    expect(mapPaymentStatus(order({ paymentGatewayNames: ["Cash on Delivery (COD)"] }))).toBe("cod");
    expect(mapPaymentStatus(order({ paymentGatewayNames: ["cash_on_delivery"] }))).toBe("cod");
  });

  it("maps financial status otherwise", () => {
    expect(mapPaymentStatus(order({ displayFinancialStatus: "PAID" }))).toBe("paid");
    expect(mapPaymentStatus(order({ displayFinancialStatus: "PENDING" }))).toBe("pending");
    expect(mapPaymentStatus(order({ displayFinancialStatus: "AUTHORIZED" }))).toBe("pending");
  });

  it("maps refunds", () => {
    expect(mapRefundStatus(order({ displayFinancialStatus: "REFUNDED" }))).toBe("processed");
    expect(mapRefundStatus(order({ displayFinancialStatus: "PARTIALLY_REFUNDED" }))).toBe("pending");
    expect(mapRefundStatus(order({ displayFinancialStatus: "PAID" }))).toBe("none");
  });
});

describe("line items", () => {
  it("takes size and colour from the variant options", () => {
    const [item] = mapLineItems(order());
    expect(item.productName).toBe("Anarkali Salwar Suit Set");
    expect(item.sku).toBe("SS-ANR-L-MAR");
    expect(item.size).toBe("L");
    expect(item.color).toBe("Maroon");
    expect(item.quantity).toBe(2);
    expect(item.price).toBe(2000); // 1999.50 rounded
    expect(item.imageUrl).toBe("https://cdn.shopify.com/x.jpg");
  });

  it("falls back to the variant title when options are absent", () => {
    const node = order();
    node.lineItems!.nodes[0].variant = null;
    const [item] = mapLineItems(node);
    expect(item.size).toBe("L / Maroon");
    expect(item.color).toBe("—");
  });

  it("survives a line item with nothing filled in", () => {
    const node = order();
    node.lineItems!.nodes[0] = {
      id: "gid://shopify/LineItem/1",
      title: null,
      quantity: null,
      sku: null,
      variantTitle: null,
      image: null,
      originalUnitPriceSet: null,
      variant: null,
    };
    const [item] = mapLineItems(node);
    expect(item.productName).toBe("Untitled product");
    expect(item.quantity).toBe(1);
    expect(item.price).toBe(0);
    expect(item.imageUrl).toBeNull();
  });
});

describe("status ownership", () => {
  it("starts a new order at 'new', or 'fulfilled'/'cancelled' when Shopify says so", () => {
    expect(mapInitialStatus(order())).toBe("new");
    expect(mapInitialStatus(order({ displayFulfillmentStatus: "FULFILLED" }))).toBe("fulfilled");
    expect(mapInitialStatus(order({ cancelledAt: "2026-08-02T09:00:00Z" }))).toBe("cancelled");
  });

  it("never drags a CRM-advanced order backwards on re-sync", () => {
    // The order has been shipped and manifested in the CRM; Shopify still shows
    // it unfulfilled. Re-syncing must leave the CRM status alone.
    expect(shopifyOwnedStatus(order(), "manifested")).toBeNull();
    expect(shopifyOwnedStatus(order(), "completed")).toBeNull();
    expect(shopifyOwnedStatus(order({ displayFulfillmentStatus: "FULFILLED" }), "completed")).toBeNull();
  });

  it("does propagate a cancellation made on Shopify", () => {
    expect(shopifyOwnedStatus(order({ cancelledAt: "2026-08-02T09:00:00Z" }), "processing")).toBe("cancelled");
  });

  it("is idempotent once already cancelled", () => {
    expect(shopifyOwnedStatus(order({ cancelledAt: "2026-08-02T09:00:00Z" }), "cancelled")).toBeNull();
  });
});

/**
 * Regression: a mapped order must survive Mongoose schema validation.
 *
 * The mapper returning "" for a missing address is only half the story — the
 * schema has to accept it. It previously did not (`required: true` rejects an
 * empty string), so every address-less Shopify order was silently skipped at
 * import. `validate()` needs no database connection.
 */
describe("mapped orders satisfy the Mongoose schema", () => {
  it("accepts an order with no shipping or billing address", async () => {
    const { Orders } = await import("@db/models");
    const m = mapOrder(
      order({ shippingAddress: null, billingAddress: null, phone: null, customer: null }),
    );
    const doc = new Orders({
      _id: 1,
      storeId: 1,
      shopifyOrderId: m.shopifyOrderId,
      orderNumber: m.orderNumber,
      customerName: m.customerName,
      customerPhone: m.customerPhone,
      customerEmail: m.customerEmail,
      address1: m.address1,
      address2: m.address2,
      city: m.city,
      state: m.state,
      pincode: m.pincode,
      country: m.country,
      orderDate: m.orderDate,
      paymentMethod: m.paymentMethod,
      paymentStatus: m.paymentStatus,
      refundStatus: m.refundStatus,
      totalAmount: m.totalAmount,
      status: mapInitialStatus(order()),
    });
    await expect(doc.validate()).resolves.toBeUndefined();
  });

  it("accepts a fully populated order", async () => {
    const { Orders } = await import("@db/models");
    const m = mapOrder(order());
    const doc = new Orders({ _id: 2, storeId: 1, ...m, status: "new" });
    await expect(doc.validate()).resolves.toBeUndefined();
  });

  it("accepts line items with nothing filled in", async () => {
    const { OrderItems } = await import("@db/models");
    const node = order();
    node.lineItems!.nodes[0] = {
      id: "gid://shopify/LineItem/1",
      title: null, quantity: null, sku: null, variantTitle: null,
      image: null, originalUnitPriceSet: null, variant: null,
    };
    const [item] = mapLineItems(node);
    const doc = new OrderItems({ _id: 1, orderId: 1, ...item });
    await expect(doc.validate()).resolves.toBeUndefined();
  });
});

/**
 * Requirement-driven matrix: every shipping field Shopify may omit. In each
 * case the order must still map (never be dropped), the missing value must stay
 * empty rather than being invented, and `addressComplete` must be false.
 */
describe("incomplete shipping information", () => {
  const address = () => ({
    name: "Meera Gupta",
    address1: "12 MG Road",
    address2: null,
    city: "Jaipur",
    province: "Rajasthan",
    provinceCode: "RJ",
    zip: "302011",
    country: "India",
    phone: "+919812345678",
  });

  it("complete address → addressComplete true, nothing missing", () => {
    const m = mapOrder(order());
    expect(m.addressComplete).toBe(true);
    expect(missingShippingFields(m)).toEqual([]);
  });

  it("missing state → imported, flagged, state left empty", () => {
    const m = mapOrder(order({ shippingAddress: { ...address(), province: null, provinceCode: null } }));
    expect(m.state).toBe("");
    expect(m.addressComplete).toBe(false);
    expect(missingShippingFields(m)).toEqual(["state"]);
    expect(m.city).toBe("Jaipur"); // everything else still mapped
  });

  it("missing pincode → imported and flagged", () => {
    const m = mapOrder(order({ shippingAddress: { ...address(), zip: null } }));
    expect(m.pincode).toBe("");
    expect(missingShippingFields(m)).toEqual(["pincode"]);
  });

  it("missing address1 → imported and flagged", () => {
    const m = mapOrder(order({ shippingAddress: { ...address(), address1: null } }));
    expect(m.address1).toBe("");
    expect(missingShippingFields(m)).toEqual(["address1"]);
  });

  it("missing city → imported and flagged", () => {
    const m = mapOrder(order({ shippingAddress: { ...address(), city: null } }));
    expect(m.city).toBe("");
    expect(missingShippingFields(m)).toEqual(["city"]);
  });

  it("missing phone at every level → imported and flagged", () => {
    const m = mapOrder(
      order({
        phone: null,
        shippingAddress: { ...address(), phone: null },
        customer: { id: "gid://shopify/Customer/77", displayName: "Meera Gupta", firstName: "Meera", lastName: "Gupta", email: null, phone: null },
      }),
    );
    expect(m.customerPhone).toBe("");
    expect(missingShippingFields(m)).toEqual(["customerPhone"]);
  });

  it("completely missing shipping address → imported, every address field flagged", () => {
    const m = mapOrder(
      order({ shippingAddress: null, billingAddress: null, phone: null, customer: null }),
    );
    expect(m.addressComplete).toBe(false);
    expect(missingShippingFields(m)).toEqual([
      "customerName", "customerPhone", "address1", "city", "state", "pincode",
    ]);
    // Still a real, importable order — identity and money survive.
    expect(m.shopifyGid).toBe("gid://shopify/Order/5123456789");
    expect(m.orderNumber).toBe("#1042");
    expect(m.totalAmount).toBe(3999);
  });

  it("no invented placeholder values anywhere", () => {
    const m = mapOrder(order({ shippingAddress: null, billingAddress: null, phone: null, customer: null }));
    const values = [m.customerName, m.customerPhone, m.address1, m.city, m.state, m.pincode];
    for (const v of values) {
      expect(v).toBe("");
      expect(v).not.toMatch(/N\/A|000000|unknown|placeholder/i);
    }
  });
});

describe("phone and state sourcing", () => {
  it("uses the order-level phone first", () => {
    expect(mapOrder(order()).customerPhone).toBe("+919812345678");
  });

  it("falls back to the shipping address phone, then the customer phone", () => {
    const base = {
      name: "X", address1: "1 St", address2: null, city: "C",
      province: "P", provinceCode: "PC", zip: "1", country: "India",
    };
    expect(
      mapOrder(order({ phone: null, shippingAddress: { ...base, phone: "+91111" } })).customerPhone,
    ).toBe("+91111");
    expect(
      mapOrder(
        order({
          phone: null,
          shippingAddress: { ...base, phone: null },
          customer: { id: "g", displayName: "X", firstName: null, lastName: null, email: null, phone: "+91222" },
        }),
      ).customerPhone,
    ).toBe("+91222");
  });

  it("maps province, or provinceCode when the full name is absent", () => {
    const base = {
      name: "X", address1: "1 St", address2: null, city: "C",
      zip: "302011", country: "India", phone: "+91999",
    };
    expect(mapOrder(order({ shippingAddress: { ...base, province: "Rajasthan", provinceCode: "RJ" } })).state).toBe("Rajasthan");
    expect(mapOrder(order({ shippingAddress: { ...base, province: null, provinceCode: "RJ" } })).state).toBe("RJ");
  });
});

/**
 * Fields the recurring-customer report depends on. The Shopify customer id is
 * the grouping key, so losing it silently would make every customer look like a
 * one-off order.
 */
describe("customer identity and Shopify status fields", () => {
  it("carries the Shopify customer GID through", () => {
    expect(mapOrder(order()).shopifyCustomerId).toBe("gid://shopify/Customer/77");
  });

  it("is null when Shopify recorded no customer", () => {
    expect(mapOrder(order({ customer: null })).shopifyCustomerId).toBeNull();
  });

  it("keeps the currency and Shopify's own fulfillment status", () => {
    const m = mapOrder(order());
    expect(m.currencyCode).toBe("INR");
    expect(m.shopifyFulfillmentStatus).toBe("UNFULFILLED");
    expect(mapOrder(order({ displayFulfillmentStatus: "PARTIALLY_FULFILLED" })).shopifyFulfillmentStatus)
      .toBe("PARTIALLY_FULFILLED");
  });

  it("falls back to the money bag currency when the order has none", () => {
    const m = mapOrder(order({ currencyCode: null }));
    expect(m.currencyCode).toBe("INR");
  });

  it("leaves currency and fulfillment null rather than inventing them", () => {
    const m = mapOrder(
      order({ currencyCode: null, displayFulfillmentStatus: null, totalPriceSet: { shopMoney: { amount: "10" } } }),
    );
    expect(m.currencyCode).toBeNull();
    expect(m.shopifyFulfillmentStatus).toBeNull();
  });
});
