import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, authedProc } from "../auth";
import "../queries/connection";
import { OrderItems, Orders, Stores, toApi } from "@db/models";
import type { PublicStore } from "@db/rows";

/**
 * Repeat (recurring) customers, derived entirely from synced Shopify order
 * data. Customers are grouped by Shopify's own customer GID — names and phone
 * numbers repeat across people and change over time, so they are not a safe
 * identity.
 *
 * Nothing here touches Shiprocket: no courier, AWB, manifest, scan or tracking
 * field is read or returned.
 */

/** Latest non-empty value, else the first non-empty seen, else "". */
function pick(latest: string | null | undefined, all: (string | null | undefined)[]): string {
  if (latest && latest.trim()) return latest;
  return all.find((v) => v && v.trim()) ?? "";
}

export const recurringRouter = router({
  /** Full Shopify order history for one customer. */
  byCustomer: authedProc
    .input(z.object({ storeId: z.number(), shopifyCustomerId: z.string().min(1) }))
    .query(async ({ input }) => {
      const orders = await Orders.find({
        storeId: input.storeId,
        shopifyCustomerId: input.shopifyCustomerId,
      })
        .sort({ orderDate: 1, _id: 1 })
        .lean();

      if (!orders.length) {
        throw new TRPCError({ code: "NOT_FOUND", message: "No orders found for this customer" });
      }

      const items = await OrderItems.find({ orderId: { $in: orders.map((o) => o._id) } }).lean();
      const itemsByOrder = new Map<number, typeof items>();
      for (const it of items) {
        const list = itemsByOrder.get(it.orderId) ?? [];
        list.push(it);
        itemsByOrder.set(it.orderId, list);
      }

      const store = toApi<PublicStore>(await Stores.findById(input.storeId).lean());
      const latest = orders[orders.length - 1];

      return {
        customer: {
          shopifyCustomerId: input.shopifyCustomerId,
          customerName: pick(latest.customerName, orders.map((o) => o.customerName)),
          customerPhone: pick(latest.customerPhone, orders.map((o) => o.customerPhone)),
          customerEmail: pick(latest.customerEmail, orders.map((o) => o.customerEmail)) || null,
          storeId: input.storeId,
          storeName: store?.name ?? "",
          storeDomain: store?.domain ?? "",
          totalOrders: orders.length,
          totalOrderValue: orders.reduce((sum, o) => sum + (o.totalAmount ?? 0), 0),
          firstOrderDate: orders[0].orderDate,
          lastOrderDate: latest.orderDate,
          currencyCode: latest.currencyCode ?? null,
        },
        orders: orders.map((o) => ({
          id: o._id as number,
          orderNumber: o.orderNumber,
          shopifyOrderId: o.shopifyOrderId,
          orderDate: o.orderDate,
          totalAmount: o.totalAmount,
          currencyCode: o.currencyCode ?? null,
          paymentMethod: o.paymentMethod,
          paymentStatus: o.paymentStatus,
          // Shopify's own status where we have it; otherwise derived from the
          // fulfilled timestamp Shopify gave us.
          fulfillmentStatus:
            o.shopifyFulfillmentStatus ?? (o.fulfilledAt ? "FULFILLED" : "UNFULFILLED"),
          orderStatus: o.cancelledAt ? "CANCELLED" : "OPEN",
          items: (itemsByOrder.get(o._id as number) ?? []).map((it) => ({
            productName: it.productName,
            sku: it.sku,
            quantity: it.quantity,
            price: it.price,
          })),
        })),
      };
    }),
});
