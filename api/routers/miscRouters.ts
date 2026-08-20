import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, authedProc, roleProc } from "../auth";
import "../queries/connection";
import {
  ActivityLogs,
  Comments,
  ManifestItems,
  Orders,
  Shipments,
  Users,
  toApi,
} from "@db/models";
import type { ActivityLogRow, CommentRow, DirectoryRow, UserRef } from "@db/rows";
import type { User } from "@db/schema";
import { logActivity } from "../helpers";
import { hashPassword } from "../session";
/** Plain Mongo query object — avoids Mongoose's very expensive FilterQuery<> generic. */
type MongoFilter = Record<string, unknown>;


/** MySQL `LIKE '%x%'` was case-insensitive under the default collation. */
function contains(value: string) {
  return { $regex: value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
}

/** `SUM(CASE WHEN status != 'cancelled' THEN totalAmount ELSE 0 END)` */
const nonCancelledRevenue = {
  $sum: { $cond: [{ $ne: ["$status", "cancelled"] }, "$totalAmount", 0] },
};

/**
 * `DATE(orderDate)` produced a `YYYY-MM-DD` bucket in MySQL. `$dateToString`
 * is the direct equivalent; buckets are UTC.
 */
const dayBucket = { $dateToString: { format: "%Y-%m-%d", date: "$orderDate" } };

/* -------------------------------- Comments -------------------------------- */

export const commentRouter = router({
  add: roleProc("admin", "manager", "operations")
    .input(
      z.object({
        orderId: z.number(),
        body: z.string().min(1).max(2000),
        parentId: z.number().optional(),
        isImportant: z.boolean().default(false),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const order = await Orders.findById(input.orderId).lean();
      if (!order) throw new TRPCError({ code: "NOT_FOUND", message: "Order not found" });
      const created = await Comments.create({
        orderId: input.orderId,
        userId: ctx.user.id,
        parentId: input.parentId ?? null,
        body: input.body,
        isImportant: input.isImportant,
      });
      await logActivity({
        user: ctx.user,
        orderId: input.orderId,
        storeId: order.storeId,
        module: "comments",
        action: "Comment added",
        details: input.isImportant ? `[Important] ${input.body.slice(0, 120)}` : input.body.slice(0, 120),
      });
      return toApi<CommentRow>(
        await Comments.findById(created._id)
          .populate({ path: "user", select: "name avatarColor role" })
          .lean(),
      );
    }),

  toggleImportant: roleProc("admin", "manager", "operations")
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const c = await Comments.findById(input.id).lean();
      if (!c) throw new TRPCError({ code: "NOT_FOUND", message: "Comment not found" });
      await Comments.updateOne({ _id: input.id }, { $set: { isImportant: !c.isImportant } });
      await logActivity({
        user: ctx.user,
        orderId: c.orderId,
        module: "comments",
        action: c.isImportant ? "Comment unpinned" : "Comment pinned as important",
      });
      return { ok: true, isImportant: !c.isImportant };
    }),
});

/* --------------------------------- Users ---------------------------------- */

export const userRouter = router({
  /** Any signed-in user can see the team directory (for assignment filters). */
  directory: authedProc.query(async () => {
    const rows = await Users.find({ status: "active" })
      .select("name role status avatarColor")
      .sort({ name: 1 })
      .lean();
    return toApi<DirectoryRow[]>(rows);
  }),

  list: roleProc("admin").query(async () => {
    const all = toApi<User[]>(await Users.find().sort({ _id: 1 }).lean());
    return all.map(({ passwordHash: _ph, ...u }) => u);
  }),

  create: roleProc("admin")
    .input(
      z.object({
        name: z.string().min(2),
        email: z.string().email(),
        phone: z.string().optional(),
        password: z.string().min(6),
        role: z.enum(["admin", "manager", "operations", "viewer"]),
        avatarColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#6366f1"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const email = input.email.toLowerCase().trim();
      const existing = await Users.findOne({ email }).lean();
      if (existing) throw new TRPCError({ code: "CONFLICT", message: "Email already in use" });
      const created = await Users.create({
        name: input.name,
        email,
        phone: input.phone ?? null,
        passwordHash: hashPassword(input.password),
        role: input.role,
        avatarColor: input.avatarColor,
      });
      await logActivity({
        user: ctx.user,
        module: "users",
        action: "User created",
        newValue: `${input.name} (${input.role})`,
      });
      return { id: created._id as number };
    }),

  update: roleProc("admin")
    .input(
      z.object({
        id: z.number(),
        name: z.string().min(2),
        phone: z.string().optional(),
        role: z.enum(["admin", "manager", "operations", "viewer"]),
        password: z.string().min(6).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const target = await Users.findById(input.id).lean();
      if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });
      await Users.updateOne(
        { _id: input.id },
        {
          $set: {
            name: input.name,
            phone: input.phone ?? null,
            role: input.role,
            ...(input.password ? { passwordHash: hashPassword(input.password) } : {}),
          },
        },
      );
      await logActivity({
        user: ctx.user,
        module: "users",
        action: target.role !== input.role ? "Permission changed" : "User updated",
        prevValue: `${target.name} (${target.role})`,
        newValue: `${input.name} (${input.role})`,
      });
      return { ok: true };
    }),

  toggleStatus: roleProc("admin")
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      if (input.id === ctx.user.id) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "You cannot deactivate yourself" });
      }
      const target = await Users.findById(input.id).lean();
      if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });
      const next = target.status === "active" ? "inactive" : "active";
      await Users.updateOne({ _id: input.id }, { $set: { status: next } });
      await logActivity({
        user: ctx.user,
        module: "users",
        action: next === "inactive" ? "User deactivated" : "User reactivated",
        newValue: target.name,
      });
      return { ok: true, status: next };
    }),
});

/* ------------------------------ Activity logs ----------------------------- */

export const logRouter = router({
  list: roleProc("admin", "manager")
    .input(
      z.object({
        userId: z.number().optional(),
        module: z.string().optional(),
        storeId: z.number().optional(),
        action: z.string().optional(),
        from: z.date().optional(),
        to: z.date().optional(),
        search: z.string().optional(),
        limit: z.number().min(1).max(300).default(150),
      }),
    )
    .query(async ({ input }) => {
      const and: MongoFilter[] = [];
      if (input.userId) and.push({ userId: input.userId });
      if (input.module) and.push({ module: input.module });
      if (input.storeId) and.push({ storeId: input.storeId });
      if (input.action) and.push({ action: contains(input.action) });
      if (input.from) and.push({ createdAt: { $gte: input.from } });
      if (input.to) and.push({ createdAt: { $lte: input.to } });
      if (input.search?.trim()) {
        const q = contains(input.search.trim());
        and.push({
          $or: [{ action: q }, { details: q }, { userName: q }, { newValue: q }],
        });
      }
      const rows = await ActivityLogs.find(and.length ? { $and: and } : {})
        .sort({ createdAt: -1 })
        .limit(input.limit)
        .populate([
          { path: "store", select: "name" },
          { path: "order", select: "orderNumber" },
        ])
        .lean();
      return toApi<ActivityLogRow[]>(rows);
    }),
});

/* -------------------------------- Dashboard ------------------------------- */

export const dashboardRouter = router({
  stats: authedProc
    .input(z.object({ from: z.date(), to: z.date() }))
    .query(async ({ input }) => {
      const inRange = { orderDate: { $gte: input.from, $lte: input.to } };

      const byStatusRaw = await Orders.aggregate<{ _id: string; n: number; value: number }>([
        { $match: inRange },
        { $group: { _id: "$status", n: { $sum: 1 }, value: { $sum: "$totalAmount" } } },
      ]);
      const byStatus = byStatusRaw.map((r) => ({ status: r._id, n: r.n, value: Number(r.value) }));

      const statusMap = Object.fromEntries(byStatus.map((r) => [r.status, { n: r.n, value: r.value }]));
      const total = byStatus.reduce((s, r) => s + r.n, 0);
      const totalSales = byStatus
        .filter((r) => r.status !== "cancelled")
        .reduce((s, r) => s + r.value, 0);

      const byStoreRaw = await Orders.aggregate<{
        _id: number;
        n: number;
        value: number;
        store: Array<{ _id: number; name: string; logoColor: string }>;
      }>([
        { $match: inRange },
        { $group: { _id: "$storeId", n: { $sum: 1 }, value: nonCancelledRevenue } },
        {
          $lookup: {
            from: "stores",
            localField: "_id",
            foreignField: "_id",
            as: "store",
          },
        },
        { $match: { "store.0": { $exists: true } } },
      ]);
      const byStore = byStoreRaw.map((r) => ({
        storeId: r._id,
        storeName: r.store[0]?.name ?? "",
        logoColor: r.store[0]?.logoColor ?? "#0ea5e9",
        n: r.n,
        value: Number(r.value),
      }));

      // Daily trend within range
      const trendRaw = await Orders.aggregate<{ _id: string; n: number; value: number }>([
        { $match: inRange },
        { $group: { _id: dayBucket, n: { $sum: 1 }, value: nonCancelledRevenue } },
        { $sort: { _id: 1 } },
      ]);
      const trend = trendRaw.map((r) => ({ day: r._id, count: r.n, value: Number(r.value) }));

      const recentLogs = await ActivityLogs.find()
        .sort({ createdAt: -1 })
        .limit(12)
        .populate([
          { path: "store", select: "name" },
          { path: "order", select: "orderNumber" },
        ])
        .lean();

      const teamActivityRaw = await ActivityLogs.aggregate<{
        _id: { userName: string; userRole: string };
        n: number;
      }>([
        { $match: { createdAt: { $gte: input.from, $lte: input.to } } },
        { $group: { _id: { userName: "$userName", userRole: "$userRole" }, n: { $sum: 1 } } },
        { $sort: { n: -1 } },
        { $limit: 6 },
      ]);
      const teamActivity = teamActivityRaw.map((r) => ({
        userName: r._id.userName,
        userRole: r._id.userRole,
        n: r.n,
      }));

      return {
        kpis: {
          total,
          newOrders: statusMap["new"]?.n ?? 0,
          readyToShip: (statusMap["new"]?.n ?? 0) + (statusMap["processing"]?.n ?? 0) + (statusMap["shipment_created"]?.n ?? 0),
          fulfilled: (statusMap["fulfilled"]?.n ?? 0) + (statusMap["manifested"]?.n ?? 0) + (statusMap["scanned"]?.n ?? 0) + (statusMap["completed"]?.n ?? 0),
          pendingManifest: statusMap["fulfilled"]?.n ?? 0,
          scanned: (statusMap["manifested"]?.n ?? 0) + (statusMap["scanned"]?.n ?? 0) + (statusMap["completed"]?.n ?? 0),
          cancelled: statusMap["cancelled"]?.n ?? 0,
          totalSales,
        },
        byStatus: byStatus.map((r) => ({ status: r.status, count: r.n })),
        byStore,
        trend,
        recentLogs: toApi<ActivityLogRow[]>(recentLogs),
        teamActivity,
      };
    }),
});

/* -------------------------------- Customers ------------------------------- */

export const customerRouter = router({
  list: authedProc
    .input(z.object({ search: z.string().optional() }))
    .query(async ({ input }) => {
      const match: MongoFilter = {};
      if (input.search?.trim()) {
        const q = contains(input.search.trim());
        match.$or = [{ customerName: q }, { customerPhone: q }];
      }
      const rows = await Orders.aggregate<{
        _id: {
          name: string;
          phone: string;
          email: string | null;
          city: string;
          state: string;
        };
        ordersCount: number;
        totalSpent: number;
        lastOrderAt: Date;
      }>([
        ...(Object.keys(match).length ? [{ $match: match }] : []),
        {
          $group: {
            _id: {
              name: "$customerName",
              phone: "$customerPhone",
              email: "$customerEmail",
              city: "$city",
              state: "$state",
            },
            ordersCount: { $sum: 1 },
            totalSpent: nonCancelledRevenue,
            lastOrderAt: { $max: "$orderDate" },
          },
        },
        { $sort: { lastOrderAt: -1 } },
        { $limit: 200 },
      ]);
      return rows.map((r) => ({
        name: r._id.name,
        phone: r._id.phone,
        email: r._id.email,
        city: r._id.city,
        state: r._id.state,
        ordersCount: r.ordersCount,
        totalSpent: Number(r.totalSpent),
        lastOrderAt: r.lastOrderAt,
      }));
    }),
});

/* --------------------------------- Reports -------------------------------- */

export const reportRouter = router({
  summary: authedProc.query(async () => {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const revenueByStoreRaw = await Orders.aggregate<{
      _id: number;
      revenue: number;
      orders: number;
      store: Array<{ name: string; logoColor: string }>;
    }>([
      { $group: { _id: "$storeId", revenue: nonCancelledRevenue, orders: { $sum: 1 } } },
      { $lookup: { from: "stores", localField: "_id", foreignField: "_id", as: "store" } },
      { $match: { "store.0": { $exists: true } } },
    ]);
    const revenueByStore = revenueByStoreRaw.map((r) => ({
      name: r.store[0]?.name ?? "",
      logoColor: r.store[0]?.logoColor ?? "#0ea5e9",
      revenue: Number(r.revenue),
      orders: r.orders,
    }));

    const byCourierRaw = await Shipments.aggregate<{ _id: string; n: number }>([
      { $match: { courier: { $ne: "—" } } },
      { $group: { _id: "$courier", n: { $sum: 1 } } },
    ]);
    const byCourier = byCourierRaw.map((r) => ({ courier: r._id, n: r.n }));

    const byPaymentRaw = await Orders.aggregate<{ _id: string; n: number }>([
      { $group: { _id: "$paymentMethod", n: { $sum: 1 } } },
    ]);
    const byPayment = byPaymentRaw.map((r) => ({ method: r._id, n: r.n }));

    const dailyRevenueRaw = await Orders.aggregate<{ _id: string; revenue: number; orders: number }>([
      { $match: { orderDate: { $gte: since } } },
      { $group: { _id: dayBucket, revenue: nonCancelledRevenue, orders: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]);
    const dailyRevenue = dailyRevenueRaw.map((r) => ({
      day: r._id,
      revenue: Number(r.revenue),
      orders: r.orders,
    }));

    const funnelRaw = await Orders.aggregate<{ _id: string; n: number }>([
      { $group: { _id: "$status", n: { $sum: 1 } } },
    ]);
    const funnel = funnelRaw.map((r) => ({ status: r._id, n: r.n }));

    // Team performance: assigned / shipped / scanned per user
    const teamUsers = toApi<Omit<UserRef, never>[]>(
      await Users.find({ status: "active" }).select("name role avatarColor").lean(),
    );
    const team = await Promise.all(
      teamUsers.map(async (u) => {
        const [assigned, shipped, scanned] = await Promise.all([
          Orders.countDocuments({ assignedToId: u.id }),
          ActivityLogs.countDocuments({
            userId: u.id,
            action: { $regex: "^Shipment created" },
          }),
          ManifestItems.countDocuments({ scannedById: u.id }),
        ]);
        return { ...u, assigned, shipped, scanned };
      }),
    );

    return { revenueByStore, byCourier, byPayment, dailyRevenue, funnel, team };
  }),
});
