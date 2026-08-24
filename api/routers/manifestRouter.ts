import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, authedProc, roleProc } from "../auth";
import "../queries/connection";
import {
  ManifestItems,
  Manifests,
  Orders,
  Shipments,
  toApi,
  updateOrder,
  updateOrders,
  type WithRelations,
} from "@db/models";
import type { ManifestDetail, ManifestItemRow, ManifestSummary, OrderRow } from "@db/rows";
import type { Manifest, ManifestItem } from "@db/schema";
import { logActivity } from "../helpers";
import { COURIERS } from "../simulate";
import { ShiprocketError } from "../lib/shiprocket";
import { generateManifestFor } from "../queries/shiprocketShipping";

/**
 * Orders that are shipped with `courier` and still waiting to be manifested.
 * Replaces the old `orders INNER JOIN shipments` count.
 */
async function pendingForCourier(courier: string): Promise<number> {
  const shipped = await Shipments.find({ courier }).select("orderId").lean();
  if (!shipped.length) return 0;
  return Orders.countDocuments({
    _id: { $in: shipped.map((s) => s.orderId) },
    status: "fulfilled",
  });
}

export const manifestRouter = router({
  /**
   * Couriers to open a manifest for.
   *
   * These are the couriers Shiprocket has actually assigned to shipments, not a
   * fixed list — a manifest must name the same courier as the orders scanned
   * into it, and `scan` rejects a mismatch. The static `COURIERS` list is only
   * a fallback for a fresh database with no shipments yet, so the dropdown is
   * never empty.
   */
  couriers: authedProc.query(async () => {
    const assigned = await Shipments.distinct("courier", { courier: { $ne: null } });
    const names = assigned.filter((c): c is string => Boolean(c && c.trim())).sort();
    return names.length ? names : COURIERS;
  }),

  list: authedProc.query(async () => {
    const all = await Manifests.find().sort({ createdAt: -1 }).limit(50).lean();
    return Promise.all(
      all.map(async (m) => {
        const scanned = await ManifestItems.countDocuments({ manifestId: m._id });
        const pending = await pendingForCourier(m.courier);
        const total = scanned + pending;
        return {
          ...toApi<ManifestSummary>(m),
          scanned,
          pending,
          total,
          progress: total === 0 ? 100 : Math.round((scanned / total) * 100),
        };
      }),
    );
  }),

  create: roleProc("admin", "manager", "operations")
    .input(z.object({ courier: z.string().min(2) }))
    .mutation(async ({ ctx, input }) => {
      const n = await Manifests.countDocuments();
      const manifestNumber = `MNF-${1024 + n + 1}`;
      const created = await Manifests.create({
        manifestNumber,
        courier: input.courier,
        createdById: ctx.user.id,
      });
      await logActivity({
        user: ctx.user,
        module: "manifest",
        action: "Manifest created",
        newValue: manifestNumber,
        details: `Courier: ${input.courier}`,
      });
      return toApi<Manifest>(await Manifests.findById(created._id).lean());
    }),

  byId: authedProc.input(z.object({ id: z.number() })).query(async ({ input }) => {
    const manifest = await Manifests.findById(input.id)
      .populate({
        path: "items",
        options: { sort: { scannedAt: -1 } },
        populate: {
          path: "order",
          populate: [
            { path: "store" },
            { path: "items" },
            { path: "shipment" },
            { path: "assignedTo", select: "name avatarColor" },
          ],
        },
      })
      .lean();
    if (!manifest) throw new TRPCError({ code: "NOT_FOUND", message: "Manifest not found" });

    const items = toApi<ManifestItemRow[]>((manifest as WithRelations<typeof manifest>).items ?? []);
    const pending = await pendingForCourier(manifest.courier);
    const scanned = items.length;
    const total = scanned + pending;
    return {
      ...toApi<Manifest>(manifest),
      items,
      scanned,
      pending,
      total,
      progress: total === 0 ? 100 : Math.round((scanned / total) * 100),
    } satisfies ManifestDetail;
  }),

  /**
   * Scan Order / AWB → find order → verify → add to manifest → update status.
   */
  scan: roleProc("admin", "manager", "operations")
    .input(z.object({ manifestId: z.number(), code: z.string().min(3) }))
    .mutation(async ({ ctx, input }) => {
      const manifest = await Manifests.findById(input.manifestId).lean();
      if (!manifest) throw new TRPCError({ code: "NOT_FOUND", message: "Manifest not found" });
      if (manifest.status === "closed") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This manifest is closed" });
      }
      const code = input.code.trim();
      const withRelations = [{ path: "store" }, { path: "items" }, { path: "shipment" }];

      let doc = await Orders.findOne({ orderNumber: code }).populate(withRelations).lean();
      if (!doc) {
        const ship = await Shipments.findOne({ awb: code.toUpperCase() }).lean();
        if (ship) {
          doc = await Orders.findById(ship.orderId).populate(withRelations).lean();
        }
      }
      if (!doc) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Order not found" });
      }
      const order = toApi<OrderRow>(doc);
      // No AWB means no parcel: either Ship was never pressed, or the
      // Shiprocket order exists but no courier has been assigned to it yet.
      if (!order.shipment?.awb) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Order ${order.orderNumber} has no AWB yet — ship it first`,
        });
      }
      if (order.status === "cancelled") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Order ${order.orderNumber} is cancelled and cannot be manifested`,
        });
      }
      const alreadyHere = await ManifestItems.findOne({
        manifestId: manifest._id,
        orderId: order.id,
      }).lean();
      if (alreadyHere) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "Order already added to this manifest",
        });
      }
      const elsewhere = await ManifestItems.findOne({
        orderId: order.id,
        manifestId: { $ne: manifest._id },
      })
        .populate("manifest")
        .lean();
      if (elsewhere) {
        const { manifest: other } = elsewhere as unknown as ManifestItem & { manifest: Manifest };
        throw new TRPCError({
          code: "CONFLICT",
          message: `Order already scanned into manifest ${other.manifestNumber}`,
        });
      }
      if (!["fulfilled", "manifested", "scanned"].includes(order.status)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Order ${order.orderNumber} is not ready for manifest (status: ${order.status})`,
        });
      }
      if (order.shipment.courier !== manifest.courier) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Courier mismatch — this order ships via ${order.shipment.courier ?? "an unassigned courier"}, manifest is for ${manifest.courier}`,
        });
      }
      await ManifestItems.create({
        manifestId: manifest._id,
        orderId: order.id,
        scannedById: ctx.user.id,
      });
      await updateOrder(order.id, { status: "manifested" });
      await logActivity({
        user: ctx.user,
        orderId: order.id,
        storeId: order.storeId,
        module: "manifest",
        action: `Order added to Manifest #${manifest.manifestNumber}`,
        prevValue: order.status,
        newValue: "manifested",
      });
      await logActivity({
        user: ctx.user,
        orderId: order.id,
        storeId: order.storeId,
        module: "manifest",
        action: "Order scanned",
        details: `AWB ${order.shipment.awb} scanned by ${ctx.user.name}`,
      });
      return { ok: true, order };
    }),

  close: roleProc("admin", "manager")
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const manifest = await Manifests.findById(input.id).populate("items").lean();
      if (!manifest) throw new TRPCError({ code: "NOT_FOUND", message: "Manifest not found" });
      if (manifest.status === "closed") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This manifest is already closed" });
      }
      const items = ((manifest as WithRelations<typeof manifest>).items ?? []) as Array<{ orderId: number }>;
      const ids = items.map((i) => i.orderId);

      /*
       * Ask Shiprocket for the real manifest document *before* closing anything.
       * A manifest closed without paperwork is a handover with nothing to hand
       * over, so a failure here leaves it open to retry.
       *
       * `generateManifestFor` groups the shipments by store and calls each
       * store's own Shiprocket account, so a manifest spanning two stores comes
       * back with two documents.
       */
      let documents: Awaited<ReturnType<typeof generateManifestFor>>["documents"] = [];
      let skipped = 0;
      if (ids.length) {
        try {
          const generated = await generateManifestFor(ids);
          documents = generated.documents;
          skipped = generated.skipped;
        } catch (e) {
          if (e instanceof ShiprocketError) {
            throw new TRPCError({ code: "BAD_REQUEST", message: e.message });
          }
          throw e;
        }
      }

      await Manifests.updateOne(
        { _id: manifest._id },
        { $set: { status: "closed", closedAt: new Date(), manifestDocuments: documents } },
      );

      if (ids.length) {
        await updateOrders(ids, { status: "completed" });
        for (const item of items) {
          await logActivity({
            user: ctx.user,
            orderId: item.orderId,
            module: "manifest",
            action: "Order status changed",
            prevValue: "manifested",
            newValue: "completed",
            details: `Manifest #${manifest.manifestNumber} handed over to ${manifest.courier}`,
          });
        }
      }
      await logActivity({
        user: ctx.user,
        module: "manifest",
        action: "Manifest closed",
        newValue: manifest.manifestNumber,
        details:
          `${ids.length} order(s) handed over to ${manifest.courier} · ` +
          `${documents.length} Shiprocket manifest document(s)` +
          // Never silently drop orders from the paperwork.
          (skipped ? ` · ${skipped} order(s) had no Shiprocket shipment and are not on it` : ""),
      });
      return { ok: true as const, documents, skipped };
    }),
});
