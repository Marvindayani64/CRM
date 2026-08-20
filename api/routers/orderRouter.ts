import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, authedProc, roleProc } from "../auth";
import "../queries/connection";
import {
  ActivityLogs,
  OrderItems,
  Orders,
  Shipments,
  Users,
  toApi,
  updateOrder,
} from "@db/models";
import type { OrderDetail, OrderRow } from "@db/rows";
import type { ActivityLog, Order } from "@db/schema";
import { logActivity } from "../helpers";
import { simulateShiprocketShipment } from "../simulate";
import { missingShippingFields, type ShippingField } from "../lib/shopify-mapping";

/** Human labels for the fields Shiprocket requires. */
const SHIPPING_FIELD_LABELS: Record<ShippingField, string> = {
  customerName: "customer name",
  customerPhone: "phone number",
  address1: "address",
  city: "city",
  state: "state",
  pincode: "pincode",
};

/** Plain Mongo query object — avoids Mongoose's very expensive FilterQuery<> generic. */
type MongoFilter = Record<string, unknown>;


const scopeEnum = z.enum(["new", "fulfilled", "cancelled", "all"]);

const listInput = z.object({
  scope: scopeEnum.default("all"),
  storeId: z.number().optional(),
  from: z.date().optional(),
  to: z.date().optional(),
  paymentStatus: z.enum(["paid", "pending", "cod"]).optional(),
  status: z
    .enum(["new", "processing", "shipment_created", "fulfilled", "manifested", "scanned", "completed", "cancelled"])
    .optional(),
  assignedToId: z.number().optional(),
  unassigned: z.boolean().optional(),
  courier: z.string().optional(),
  search: z.string().optional(),
  sort: z.enum(["date_desc", "date_asc", "amount_desc", "amount_asc"]).default("date_desc"),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(10).max(200).default(25),
});

function scopeStatuses(scope: z.infer<typeof scopeEnum>) {
  if (scope === "new") return ["new", "processing", "shipment_created"] as const;
  if (scope === "fulfilled") return ["fulfilled", "manifested", "scanned", "completed"] as const;
  if (scope === "cancelled") return ["cancelled"] as const;
  return null;
}

/** MySQL `LIKE '%x%'` was case-insensitive under the default collation. */
function contains(value: string) {
  return { $regex: value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
}

/** The relation set the orders table/drawer expects on every order. */
const ORDER_POPULATE = [
  { path: "store" },
  { path: "assignedTo", select: "name avatarColor role" },
  { path: "items" },
  { path: "shipment" },
];

export const orderRouter = router({
  list: authedProc.input(listInput).query(async ({ input }) => {
    const filter: MongoFilter = {};
    const and: MongoFilter[] = [];

    // Every predicate goes into `$and` so overlapping filters intersect exactly
    // the way the previous SQL `WHERE a AND b AND ...` did.
    const scoped = scopeStatuses(input.scope);
    if (scoped) and.push({ status: { $in: [...scoped] } });
    if (input.status) and.push({ status: input.status });
    if (input.storeId) and.push({ storeId: input.storeId });
    if (input.from) and.push({ orderDate: { $gte: input.from } });
    if (input.to) and.push({ orderDate: { $lte: input.to } });
    if (input.paymentStatus) and.push({ paymentStatus: input.paymentStatus });
    if (input.assignedToId) and.push({ assignedToId: input.assignedToId });
    if (input.unassigned) and.push({ assignedToId: null });

    if (input.search?.trim()) {
      const q = contains(input.search.trim());
      const [awbMatches, skuMatches] = await Promise.all([
        Shipments.find({ awb: q }).select("orderId").lean(),
        OrderItems.find({ sku: q }).select("orderId").lean(),
      ]);
      const extraIds = [
        ...awbMatches.map((r) => r.orderId),
        ...skuMatches.map((r) => r.orderId),
      ];
      const or: MongoFilter[] = [
        { orderNumber: q },
        { customerName: q },
        { customerPhone: q },
        { shopifyOrderId: q },
      ];
      if (extraIds.length) or.push({ _id: { $in: extraIds } });
      and.push({ $or: or });
    }

    if (input.courier) {
      const rows = await Shipments.find({ courier: input.courier }).select("orderId").lean();
      and.push({ _id: { $in: rows.map((r) => r.orderId) } });
    }
    if (and.length) filter.$and = and;

    /**
     * `_id` is a deterministic tiebreaker, and it is required for correct
     * paging: many orders share an `orderDate` (or amount), and with ties the
     * sort is not stable across separate skip/limit queries — rows would move
     * between pages, appearing twice or not at all.
     */
    const sort: Record<string, 1 | -1> =
      input.sort === "date_asc"
        ? { orderDate: 1, _id: 1 }
        : input.sort === "amount_desc"
          ? { totalAmount: -1, _id: -1 }
          : input.sort === "amount_asc"
            ? { totalAmount: 1, _id: 1 }
            : { orderDate: -1, _id: -1 };

    // `total` is the count for the *filter*, not the page, so the UI can show
    // how many orders exist beyond the current page.
    const total = await Orders.countDocuments(filter);
    const totalPages = Math.max(1, Math.ceil(total / input.pageSize));
    // Clamp: a filter change can leave the client asking for a page that no
    // longer exists, which would otherwise return an empty table.
    const page = Math.min(input.page, totalPages);

    const rows = await Orders.find(filter)
      .sort(sort)
      .skip((page - 1) * input.pageSize)
      .limit(input.pageSize)
      .populate(ORDER_POPULATE)
      .lean();

    return {
      rows: toApi<OrderRow[]>(rows),
      total,
      page,
      pageSize: input.pageSize,
      totalPages,
    };
  }),

  byId: authedProc.input(z.object({ id: z.number() })).query(async ({ input }) => {
    const order = await Orders.findById(input.id)
      .populate([
        ...ORDER_POPULATE,
        {
          path: "comments",
          options: { sort: { createdAt: -1 } },
          populate: { path: "user", select: "name avatarColor role" },
        },
      ])
      .lean();
    if (!order) throw new TRPCError({ code: "NOT_FOUND", message: "Order not found" });

    const logs = await ActivityLogs.find({ orderId: input.id })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    const assignedBy = order.assignedById
      ? await Users.findById(order.assignedById).select("name").lean()
      : null;

    return {
      ...toApi<Omit<OrderDetail, "logs" | "assignedBy">>(order),
      logs: toApi<ActivityLog[]>(logs),
      assignedBy: toApi<OrderDetail["assignedBy"]>(assignedBy),
    } satisfies OrderDetail;
  }),

  assign: roleProc("admin", "manager")
    .input(z.object({ orderIds: z.array(z.number()).min(1), userId: z.number().nullable() }))
    .mutation(async ({ ctx, input }) => {
      const target = input.userId ? await Users.findById(input.userId).lean() : null;
      if (input.userId && !target) {
        throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });
      }
      for (const id of input.orderIds) {
        const order = await Orders.findById(id).lean();
        if (!order) continue;
        const prevName = order.assignedToId
          ? (await Users.findById(order.assignedToId).select("name").lean())?.name ?? "—"
          : "Unassigned";
        await updateOrder(id, {
          assignedToId: target?._id ?? null,
          assignedAt: target ? new Date() : null,
          assignedById: target ? ctx.user.id : null,
          status: order.status === "new" && target ? "processing" : order.status,
        });
        await logActivity({
          user: ctx.user,
          orderId: id,
          storeId: order.storeId,
          module: "orders",
          action: order.assignedToId ? "Order reassigned" : "Order assigned",
          prevValue: prevName,
          newValue: target?.name ?? "Unassigned",
        });
      }
      return { ok: true, count: input.orderIds.length };
    }),

  /**
   * Ship Order → validate → Shiprocket → AWB → courier → Shopify fulfillment
   * → status update → audit log. On API failure the order stays in place with
   * the exact error saved for Retry.
   */
  ship: roleProc("admin", "manager", "operations")
    .input(z.object({ orderId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const doc = await Orders.findById(input.orderId).populate("store").lean();
      if (!doc) throw new TRPCError({ code: "NOT_FOUND", message: "Order not found" });
      const order = toApi<Order & { store: { domain: string } }>(doc);
      if (order.status === "cancelled") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Cancelled orders cannot be shipped" });
      }
      if (!["new", "processing", "shipment_created"].includes(order.status)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This order has already been shipped" });
      }
      // Shiprocket needs a complete consignee. Nothing incomplete is ever sent:
      // this is the single gate between an imported order and the courier API.
      const missing = missingShippingFields(order);
      if (missing.length) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Order validation failed — missing ${missing
            .map((f) => SHIPPING_FIELD_LABELS[f])
            .join(", ")}. Add the details in Shopify and sync again, or edit the order.`,
        });
      }
      const existing = await Shipments.findOne({ orderId: order.id }).lean();
      const attempt = (existing?.attemptCount ?? 0) + 1;
      await logActivity({
        user: ctx.user,
        orderId: order.id,
        storeId: order.storeId,
        module: "shipping",
        action: attempt === 1 ? "Ship Order clicked" : "Ship Order retried",
        details: `Calling Shiprocket API (attempt ${attempt})`,
      });

      const result = simulateShiprocketShipment(order.pincode, attempt);
      if (!result.ok) {
        if (existing) {
          await Shipments.updateOne(
            { _id: existing._id },
            { $set: { lastError: result.error, attemptCount: attempt } },
          );
        } else {
          await Shipments.create({
            orderId: order.id,
            shiprocketShipmentId: `PENDING-${order.id}`,
            awb: `PENDING-${order.id}`,
            courier: "—",
            shipmentStatus: "created",
            lastError: result.error,
            attemptCount: attempt,
          });
        }
        await updateOrder(order.id, { status: "shipment_created" });
        await logActivity({
          user: ctx.user,
          orderId: order.id,
          storeId: order.storeId,
          module: "shipping",
          action: "Shiprocket API failed",
          details: result.error,
        });
        throw new TRPCError({ code: "BAD_REQUEST", message: result.error });
      }

      if (existing) {
        await Shipments.updateOne(
          { _id: existing._id },
          {
            $set: {
              shiprocketShipmentId: result.shipmentId,
              shiprocketOrderId: result.shiprocketOrderId,
              awb: result.awb,
              courier: result.courier,
              trackingUrl: result.trackingUrl,
              labelUrl: result.labelUrl,
              shipmentStatus: "created",
              lastError: null,
              attemptCount: attempt,
            },
          },
        );
      } else {
        await Shipments.create({
          orderId: order.id,
          shiprocketShipmentId: result.shipmentId,
          shiprocketOrderId: result.shiprocketOrderId,
          awb: result.awb,
          courier: result.courier,
          trackingUrl: result.trackingUrl,
          labelUrl: result.labelUrl,
          attemptCount: attempt,
        });
      }
      await logActivity({
        user: ctx.user,
        orderId: order.id,
        storeId: order.storeId,
        module: "shipping",
        action: "Shipment created via Shiprocket",
        newValue: result.shipmentId,
        details: `AWB: ${result.awb} · Courier: ${result.courier}`,
      });
      await logActivity({
        user: ctx.user,
        orderId: order.id,
        storeId: order.storeId,
        module: "shipping",
        action: "Shopify fulfillment created",
        details: `Fulfillment synced to ${order.store.domain}`,
      });
      await updateOrder(order.id, { status: "fulfilled", fulfilledAt: new Date() });
      await logActivity({
        user: ctx.user,
        orderId: order.id,
        storeId: order.storeId,
        module: "orders",
        action: "Order status changed",
        prevValue: order.status,
        newValue: "fulfilled",
      });
      return { ok: true, awb: result.awb, courier: result.courier, trackingUrl: result.trackingUrl };
    }),

  /**
   * Cancel an order in the CRM.
   *
   * This is CRM-only: nothing is sent to Shopify, so the order stays open in
   * the Shopify admin until it is cancelled there too.
   */
  cancel: roleProc("admin", "manager")
    .input(
      z.object({
        orderId: z.number(),
        // Trimmed and length-bounded: the reason is stored on the order and in
        // the audit log, and `cancelReason` is capped at 255 in the schema.
        reason: z
          .string()
          .trim()
          .min(3, "Give a reason for cancelling this order")
          .max(255, "Keep the cancellation reason under 255 characters"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const order = await Orders.findById(input.orderId).lean();
      if (!order) throw new TRPCError({ code: "NOT_FOUND", message: "Order not found" });
      if (order.status === "cancelled") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Order is already cancelled" });
      }
      if (["manifested", "scanned", "completed"].includes(order.status)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Order is already manifested/scanned and cannot be cancelled from the CRM",
        });
      }
      await updateOrder(input.orderId, {
        status: "cancelled",
        cancelReason: input.reason,
        cancelledAt: new Date(),
        // A pending refund is a CRM to-do for a human — no refund is issued here.
        refundStatus: order.paymentStatus === "paid" ? "pending" : "none",
      });
      await logActivity({
        user: ctx.user,
        orderId: order._id,
        storeId: order.storeId,
        module: "orders",
        action: "Order cancelled",
        prevValue: order.status,
        newValue: "cancelled",
        details: input.reason,
      });
      return { ok: true };
    }),
});
