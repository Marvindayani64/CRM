import { connectMongo, disconnectMongo } from "../api/queries/connection";
import { env } from "../api/lib/env";
import {
  ActivityLogs,
  Comments,
  ManifestItems,
  Manifests,
  OrderItems,
  Orders,
  Shipments,
  Stores,
  Users,
} from "./models";
import { hashPassword } from "../api/session";
import { pick, COURIERS } from "../api/simulate";
import { makeSeedOrder } from "./seed-fixtures";
import type { OrderStatus, UserDoc } from "./schema";

const DAYS = 24 * 60 * 60 * 1000;
const daysAgo = (n: number, jitterH = 10) =>
  new Date(Date.now() - n * DAYS - Math.floor(Math.random() * jitterH) * 3600_000);

async function seed() {
  await connectMongo();
  console.log("Seeding database...");

  /* Users */
  const team = [
    { name: "Aarav Shah", email: "admin@crm.com", role: "admin", avatarColor: "#6366f1", phone: "9810010001" },
    { name: "Priya Nair", email: "priya@crm.com", role: "manager", avatarColor: "#ec4899", phone: "9810010002" },
    { name: "Ananya Iyer", email: "ananya@crm.com", role: "manager", avatarColor: "#f59e0b", phone: "9810010003" },
    { name: "Rahul Verma", email: "rahul@crm.com", role: "operations", avatarColor: "#10b981", phone: "9810010004" },
    { name: "Sneha Kulkarni", email: "sneha@crm.com", role: "operations", avatarColor: "#0ea5e9", phone: "9810010005" },
    { name: "Vikram Joshi", email: "vikram@crm.com", role: "viewer", avatarColor: "#8b5cf6", phone: "9810010006" },
  ] as const;
  for (const u of team) {
    // Idempotent, like the old ON DUPLICATE KEY UPDATE.
    const existing = await Users.findOne({ email: u.email });
    if (existing) {
      existing.set({ name: u.name });
      await existing.save();
    } else {
      await Users.create({ ...u, passwordHash: hashPassword(env.seedPassword), lastLoginAt: daysAgo(0, 8) });
    }
  }
  const allUsers = await Users.find().lean();
  const ops = allUsers.filter((u) => ["operations", "manager"].includes(u.role));
  const priya = allUsers.find((u) => u.email === "priya@crm.com")!;
  const rahul = allUsers.find((u) => u.email === "rahul@crm.com")!;
  console.log(`Users: ${allUsers.length}`);

  /*
   * Stores.
   *
   * These are demo stores that carry the sample order history — they hold no
   * Shopify credentials, so they are seeded as `disabled` with no masked token.
   * Showing them as "connected" would repeat exactly the lie this integration
   * was built to remove. Connect a real store from the UI to sync real orders.
   */
  const storeSeed = [
    { name: "Ethnic Elegance", domain: "ethnic-elegance.myshopify.com", logoColor: "#e11d48" },
    { name: "Royal Threads", domain: "royal-threads.myshopify.com", logoColor: "#7c3aed" },
    { name: "Suit Junction", domain: "suit-junction.myshopify.com", logoColor: "#0891b2" },
  ];
  for (const s of storeSeed) {
    const existing = await Stores.findOne({ domain: s.domain });
    if (existing) {
      existing.set({ name: s.name });
      await existing.save();
    } else {
      await Stores.create({
        ...s,
        apiKeyMasked: null,
        accessTokenEnc: null,
        status: "disabled",
        lastSyncAt: null,
      });
    }
  }
  const allStores = await Stores.find().sort({ _id: 1 }).lean();
  console.log(`Stores: ${allStores.length}`);

  /* Orders — distributed over the last 30 days */
  type Plan = { status: OrderStatus; count: number };
  const plan: Plan[] = [
    { status: "new", count: 26 },
    { status: "processing", count: 9 },
    { status: "fulfilled", count: 24 },
    { status: "manifested", count: 14 },
    { status: "completed", count: 22 },
    { status: "cancelled", count: 11 },
  ];
  const counters: Record<number, number> = {};
  const prefixes = ["EE", "RT", "SJ"];
  const manifestedOrderIds: Array<{ id: number; courier: string; at: Date; by: number }> = [];

  const sampleComments = [
    "Customer requested delivery after 5 PM.",
    "Need to confirm size before shipping.",
    "Customer contacted regarding address landmark.",
    "Repeat customer — pack with care instructions card.",
    "Called customer to confirm pincode, all good.",
  ];

  let seq = 0;
  for (const { status, count } of plan) {
    for (let i = 0; i < count; i++) {
      seq++;
      const storeIdx = seq % allStores.length;
      const store = allStores[storeIdx];
      counters[store._id] = (counters[store._id] ?? 0) + 1;
      const orderNumber = `#${prefixes[storeIdx]}-${1000 + counters[store._id]}`;
      const sim = makeSeedOrder(orderNumber);
      // Recency: new orders recent, completed orders older
      const age =
        status === "new" ? Math.random() * 2
        : status === "processing" ? 1 + Math.random() * 2
        : status === "fulfilled" ? 1 + Math.random() * 4
        : status === "manifested" ? 2 + Math.random() * 5
        : status === "cancelled" ? Math.random() * 25
        : 5 + Math.random() * 22;
      const orderDate = new Date(Date.now() - age * DAYS);
      const assigned = Math.random() < 0.7 ? pick(ops) : null;
      const isCancelled = status === "cancelled";
      const fulfilled = ["fulfilled", "manifested", "completed"].includes(status);

      const order = await Orders.create({
        shopifyOrderId: sim.shopifyOrderId,
        orderNumber: sim.orderNumber,
        storeId: store._id,
        customerName: sim.customerName,
        customerPhone: sim.customerPhone,
        customerEmail: sim.customerEmail,
        address1: sim.address1,
        address2: sim.address2,
        city: sim.city,
        state: sim.state,
        pincode: sim.pincode,
        country: "India",
        orderDate,
        paymentMethod: sim.paymentMethod,
        paymentStatus: sim.paymentStatus,
        refundStatus: isCancelled && sim.paymentStatus === "paid" ? pick(["pending", "processed"] as const) : "none",
        totalAmount: sim.totalAmount,
        status,
        assignedToId: assigned?._id ?? null,
        assignedAt: assigned ? new Date(orderDate.getTime() + 3600_000) : null,
        assignedById: assigned ? priya._id : null,
        cancelReason: isCancelled ? pick(["Customer requested cancellation", "Payment failed", "Out of stock — size unavailable", "Duplicate order"]) : null,
        cancelledAt: isCancelled ? new Date(orderDate.getTime() + 2 * 3600_000) : null,
        fulfilledAt: fulfilled ? new Date(orderDate.getTime() + 5 * 3600_000) : null,
        createdAt: orderDate,
        updatedAt: orderDate,
      });
      const orderId = order._id as number;
      await OrderItems.insertMany(sim.items.map((it) => ({ ...it, orderId })));

      const log = (action: string, at: Date, user: UserDoc | null, extra?: Record<string, unknown>) =>
        ActivityLogs.create({
          orderId,
          storeId: store._id,
          userId: user?._id ?? null,
          userName: user?.name ?? "System",
          userRole: user?.role ?? "system",
          module: (extra?.module as string) ?? "orders",
          action,
          createdAt: at,
          ...extra,
        });

      await log("Order imported from Shopify", orderDate, null, { newValue: orderNumber });
      if (assigned) {
        await log("Order assigned", new Date(orderDate.getTime() + 3600_000), priya, {
          prevValue: "Unassigned",
          newValue: assigned.name,
        });
      }

      if (fulfilled) {
        const courier = pick(COURIERS);
        const shipAt = new Date(orderDate.getTime() + 4 * 3600_000);
        const awb = `${courier.slice(0, 2).toUpperCase()}${String(1e10 + Math.floor(Math.random() * 9e10)).slice(0, 10)}`;
        await Shipments.create({
          orderId,
          shiprocketShipmentId: String(80_000_000 + seq * 137),
          shiprocketOrderId: `SR-${10_000_000 + seq * 91}`,
          awb,
          courier,
          // Deliberately null: a fabricated shiprocket.co URL renders as a
          // Track/Label link in the drawer that goes nowhere. Real URLs only
          // ever come from Shiprocket.
          trackingUrl: null,
          labelUrl: null,
          shipmentStatus: status === "completed" ? pick(["in_transit", "out_for_delivery", "delivered"] as const) : "created",
          attemptCount: 1,
          createdAt: shipAt,
        });
        await log("Shipment created via Shiprocket", shipAt, rahul, {
          module: "shipping",
          newValue: String(80_000_000 + seq * 137),
          details: `AWB: ${awb} · Courier: ${courier}`,
        });
        await log("Shopify fulfillment created", new Date(shipAt.getTime() + 600_000), rahul, {
          module: "shipping",
          details: `Fulfillment synced to ${store.domain}`,
        });
        if (status !== "fulfilled") {
          manifestedOrderIds.push({ id: orderId, courier, at: new Date(shipAt.getTime() + 3 * 3600_000), by: rahul._id });
        }
      } else if (isCancelled) {
        await log("Order cancelled", new Date(orderDate.getTime() + 2 * 3600_000), null, {
          prevValue: "new",
          newValue: "cancelled",
          details: "Cancelled via Shopify",
        });
      }

      if (Math.random() < 0.35 && !isCancelled) {
        await Comments.create({
          orderId,
          userId: pick(allUsers)._id,
          body: pick(sampleComments),
          isImportant: Math.random() < 0.3,
          createdAt: new Date(orderDate.getTime() + 2 * 3600_000),
        });
      }
    }
  }

  /* Manifests */
  const byCourier = new Map<string, typeof manifestedOrderIds>();
  for (const m of manifestedOrderIds) {
    byCourier.set(m.courier, [...(byCourier.get(m.courier) ?? []), m]);
  }
  let mnfSeq = 1024;
  for (const [courier, list] of byCourier) {
    // split into open (recent) and closed (older) manifests
    const closed = list.filter((x) => x.at.getTime() < Date.now() - 2 * DAYS);
    const open = list.filter((x) => x.at.getTime() >= Date.now() - 2 * DAYS);
    const groups: Array<{ items: typeof list; status: "open" | "closed" }> = [];
    if (closed.length) groups.push({ items: closed, status: "closed" });
    if (open.length) groups.push({ items: open, status: "open" });
    for (const g of groups) {
      mnfSeq++;
      const createdAt = g.items[0]?.at ?? new Date();
      const manifest = await Manifests.create({
        manifestNumber: `MNF-${mnfSeq}`,
        courier,
        status: g.status,
        createdById: rahul._id,
        createdAt,
        closedAt: g.status === "closed" ? new Date(createdAt.getTime() + 4 * 3600_000) : null,
      });
      await ManifestItems.insertMany(
        g.items.map((item) => ({
          manifestId: manifest._id,
          orderId: item.id,
          scannedAt: item.at,
          scannedById: item.by,
        })),
      );
    }
  }

  const orderCount = await Orders.countDocuments();
  const logCount = await ActivityLogs.countDocuments();
  console.log(`Orders: ${orderCount}, activity logs: ${logCount}`);
  console.log("Done.");
  await disconnectMongo();
  process.exit(0);
}

seed().catch(async (e) => {
  console.error(e);
  await disconnectMongo().catch(() => {});
  process.exit(1);
});
