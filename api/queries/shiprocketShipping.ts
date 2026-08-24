import { OrderItems, Orders, Shipments, toApi } from "@db/models";
import type { Order, OrderItem, PickupStatus, Shipment } from "@db/schema";
import { logActivity } from "../helpers";
import { env } from "../lib/env";
import {
  mapShipmentStatus,
  ShiprocketError,
  type CourierOption,
  type ShiprocketClient,
  type TrackingResult,
} from "../lib/shiprocket";
import { buildShiprocketOrderPayload, paymentMethodFor } from "../lib/shiprocket-mapping";
import { getShiprocketClient } from "./shiprocketConfig";

/**
 * Create the order at Shiprocket, assign an AWB, then book a pickup.
 *
 * Which Shiprocket account is used is decided entirely by `order.storeId`:
 * `getShiprocketClient(order.storeId)` loads that store's own credentials and
 * pickup location. There is no fallback account, so an order whose store has no
 * Shiprocket integration fails with a clear error rather than shipping on
 * somebody else's account.
 *
 * All three steps are *resumable*: each is skipped when the shipment already
 * carries its result, so a failure leaves the shipment part-built with the real
 * error recorded, and pressing Ship again continues from where it stopped
 * rather than starting over. That is what makes this safe to retry —
 * `create/adhoc` rejects a duplicate `order_id`, `assign/awb` books real
 * courier capacity and `generate/pickup` books a real collection, so none of
 * them may run twice for one order.
 *
 * Labels, invoices, manifests and tracking are on-demand actions further down
 * this file rather than steps of Ship: they are read/print operations an
 * operator triggers, not part of getting the parcel booked.
 */

/** The user shape `logActivity` needs — mirrors `ctx.user`. */
type Actor = Parameters<typeof logActivity>[0]["user"];

export type ShipResult = {
  ok: true;
  /** True when Shiprocket already had the order *and* an AWB — no API call. */
  alreadyShipped: boolean;
  /** True when the Shiprocket order already existed before this run. */
  alreadyCreated: boolean;
  storeId: number;
  shiprocketOrderId: string;
  shiprocketShipmentId: string;
  awb: string | null;
  courierId: string | null;
  courier: string | null;
  pickupScheduledDate: string | null;
  pickupTokenNumber: string | null;
};

/**
 * In-flight ship runs, keyed by order id.
 *
 * Two clicks a few milliseconds apart would otherwise both read "no Shiprocket
 * order yet" and both call `create/adhoc`, or worse both call `assign/awb` and
 * book two couriers. Sharing the promise makes the second click return the
 * first one's result.
 *
 * Per-process. Behind several server instances the other guards still hold: the
 * stored-id checks below, the unique `orderId` on `shipments`, and Shiprocket's
 * own duplicate-`order_id` rejection.
 */
const inFlightShips = new Map<number, Promise<ShipResult>>();

export function shipOrder(
  order: Order,
  user: Actor,
  opts: { courierId?: string | null } = {},
): Promise<ShipResult> {
  const running = inFlightShips.get(order.id);
  if (running) return running;

  const run = runShipWorkflow(order, user, opts).finally(() => {
    inFlightShips.delete(order.id);
  });
  inFlightShips.set(order.id, run);
  return run;
}

/* -------------------------------- Helpers --------------------------------- */

async function loadShipment(orderId: number): Promise<Shipment | null> {
  return toApi<Shipment | null>(await Shipments.findOne({ orderId }).lean());
}

/** Upsert the shipment row for this order. */
function saveShipment(orderId: number, set: Record<string, unknown>) {
  return Shipments.findOneAndUpdate(
    { orderId },
    { $set: set },
    { upsert: true, setDefaultsOnInsert: true },
  );
}

/**
 * Run one Shiprocket step, recording the real error against the shipment so
 * Retry has something to show. Re-throws so the caller stops.
 */
async function step<T>(
  order: Order,
  user: Actor,
  action: string,
  attempt: number,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    // ShiprocketError messages are written for an operator and never contain
    // credentials, tokens or Authorization headers.
    const message =
      e instanceof ShiprocketError ? e.message : "Shiprocket request failed unexpectedly. Please retry.";
    await saveShipment(order.id, { lastError: message, attemptCount: attempt });
    await logActivity({
      user,
      orderId: order.id,
      storeId: order.storeId,
      module: "shipping",
      action,
      details: message,
    });
    throw e;
  }
}

/* ------------------------- Step 1 — create the order ---------------------- */

async function ensureShiprocketOrder(
  order: Order,
  user: Actor,
  client: ShiprocketClient,
  shipment: Shipment | null,
  attempt: number,
): Promise<{ shiprocketOrderId: string; shiprocketShipmentId: string; awb: string | null; courier: string | null }> {
  if (shipment?.shiprocketOrderId && shipment.shiprocketShipmentId) {
    return {
      shiprocketOrderId: shipment.shiprocketOrderId,
      shiprocketShipmentId: shipment.shiprocketShipmentId,
      awb: shipment.awb,
      courier: shipment.courier,
    };
  }

  const created = await step(order, user, "Shiprocket order creation failed", attempt, async () => {
    const items = toApi<OrderItem[]>(await OrderItems.find({ orderId: order.id }).lean());
    return client.createOrder(
      buildShiprocketOrderPayload(order, items, {
        pickupLocation: client.pickupLocation,
        pkg: {
          length: env.shiprocket.defaultLength,
          breadth: env.shiprocket.defaultBreadth,
          height: env.shiprocket.defaultHeight,
          weight: env.shiprocket.defaultWeight,
        },
      }),
    );
  });

  await saveShipment(order.id, {
    shiprocketOrderId: created.shiprocketOrderId,
    shiprocketShipmentId: created.shiprocketShipmentId,
    // Normally null here — an AWB comes from step 2.
    awb: created.awb,
    courier: created.courier,
    shipmentStatus: "created",
    lastError: null,
    attemptCount: attempt,
  });

  await logActivity({
    user,
    orderId: order.id,
    storeId: order.storeId,
    module: "shipping",
    action: "Shiprocket order created",
    newValue: created.shiprocketOrderId,
    details: `Shiprocket order ${created.shiprocketOrderId} · shipment ${created.shiprocketShipmentId} · pickup "${client.pickupLocation}"`,
  });

  return created;
}

/* --------------------------- Step 2 — assign AWB -------------------------- */

async function ensureAwb(
  order: Order,
  user: Actor,
  client: ShiprocketClient,
  state: { shiprocketShipmentId: string; awb: string | null; courierId?: string | null; courier: string | null },
  attempt: number,
  courierId?: string | null,
): Promise<{ awb: string; courierId: string | null; courier: string | null }> {
  // An AWB is booked courier capacity. Never request a second one.
  if (state.awb) {
    return { awb: state.awb, courierId: state.courierId ?? null, courier: state.courier };
  }

  const assigned = await step(order, user, "AWB assignment failed", attempt, () =>
    client.assignAwb(state.shiprocketShipmentId, courierId),
  );

  await saveShipment(order.id, {
    awb: assigned.awb,
    courierId: assigned.courierId,
    courier: assigned.courierName,
    awbAssignedAt: new Date(),
    lastError: null,
    attemptCount: attempt,
  });

  await logActivity({
    user,
    orderId: order.id,
    storeId: order.storeId,
    module: "shipping",
    action: "AWB assigned",
    newValue: assigned.awb,
    details: `AWB ${assigned.awb} · Courier: ${assigned.courierName ?? "unnamed"}${
      courierId ? " (chosen)" : " (Shiprocket recommended)"
    }`,
  });

  return { awb: assigned.awb, courierId: assigned.courierId, courier: assigned.courierName };
}

/* -------------------------- Step 3 — book a pickup ------------------------ */

async function ensurePickup(
  order: Order,
  user: Actor,
  client: ShiprocketClient,
  state: { shiprocketShipmentId: string; pickupStatus?: PickupStatus; pickupScheduledDate?: string | null; pickupTokenNumber?: string | null },
  attempt: number,
): Promise<{ scheduledDate: string | null; tokenNumber: string | null }> {
  // A booked pickup is a real courier visit. Never request a second one.
  if (state.pickupStatus === "scheduled") {
    return {
      scheduledDate: state.pickupScheduledDate ?? null,
      tokenNumber: state.pickupTokenNumber ?? null,
    };
  }

  const pickup = await step(order, user, "Pickup request failed", attempt, () =>
    client.generatePickup([state.shiprocketShipmentId]),
  );

  await saveShipment(order.id, {
    pickupStatus: "scheduled",
    pickupScheduledDate: pickup.scheduledDate,
    pickupTokenNumber: pickup.tokenNumber,
    shipmentStatus: "pickup_scheduled",
    lastError: null,
    attemptCount: attempt,
  });

  await logActivity({
    user,
    orderId: order.id,
    storeId: order.storeId,
    module: "shipping",
    action: "Pickup scheduled",
    newValue: pickup.tokenNumber ?? "scheduled",
    details: pickup.alreadyScheduled
      ? "Shiprocket already had a pickup booked for this shipment"
      : pickup.scheduledDate
        ? `Pickup scheduled for ${pickup.scheduledDate}`
        : "Pickup requested with the courier",
  });

  return { scheduledDate: pickup.scheduledDate, tokenNumber: pickup.tokenNumber };
}

/* --------------------------------- Ship ----------------------------------- */

async function runShipWorkflow(
  order: Order,
  user: Actor,
  opts: { courierId?: string | null },
): Promise<ShipResult> {
  const before = await loadShipment(order.id);

  const alreadyCreated = Boolean(before?.shiprocketOrderId && before.shiprocketShipmentId);
  const alreadyShipped =
    alreadyCreated && Boolean(before?.awb) && before?.pickupStatus === "scheduled";
  const attempt = (before?.attemptCount ?? 0) + (alreadyShipped ? 0 : 1);

  // Nothing left to do — return the stored result without touching Shiprocket.
  if (alreadyShipped && before) {
    return {
      ok: true,
      alreadyShipped: true,
      alreadyCreated: true,
      storeId: order.storeId,
      shiprocketOrderId: before.shiprocketOrderId as string,
      shiprocketShipmentId: before.shiprocketShipmentId as string,
      awb: before.awb,
      courierId: before.courierId,
      courier: before.courier,
      pickupScheduledDate: before.pickupScheduledDate,
      pickupTokenNumber: before.pickupTokenNumber,
    };
  }

  await logActivity({
    user,
    orderId: order.id,
    storeId: order.storeId,
    module: "shipping",
    action: attempt === 1 ? "Ship Order clicked" : "Ship Order retried",
    details: `Calling Shiprocket API (attempt ${attempt})`,
  });

  // The store the order belongs to selects the Shiprocket account.
  const client = await step(order, user, "Shiprocket API failed", attempt, () =>
    getShiprocketClient(order.storeId),
  );

  const created = await ensureShiprocketOrder(order, user, client, before, attempt);
  const awb = await ensureAwb(
    order,
    user,
    client,
    { ...created, courierId: before?.courierId ?? null },
    attempt,
    opts.courierId,
  );
  const pickup = await ensurePickup(
    order,
    user,
    client,
    {
      shiprocketShipmentId: created.shiprocketShipmentId,
      pickupStatus: before?.pickupStatus,
      pickupScheduledDate: before?.pickupScheduledDate,
      pickupTokenNumber: before?.pickupTokenNumber,
    },
    attempt,
  );

  return {
    ok: true,
    alreadyShipped: false,
    alreadyCreated,
    storeId: order.storeId,
    shiprocketOrderId: created.shiprocketOrderId,
    shiprocketShipmentId: created.shiprocketShipmentId,
    awb: awb.awb,
    courierId: awb.courierId,
    courier: awb.courier,
    pickupScheduledDate: pickup.scheduledDate,
    pickupTokenNumber: pickup.tokenNumber,
  };
}

/* ----------------------------- Serviceability ----------------------------- */

/**
 * Couriers that will carry this order, quoted for the configured default
 * package. Read-only: nothing is booked, so this is safe to call from a query.
 */
export async function serviceableCouriers(
  order: Order,
): Promise<{ couriers: CourierOption[]; recommendedCourierId: string | null }> {
  const client = await getShiprocketClient(order.storeId);
  if (!order.pincode) {
    throw new ShiprocketError(
      "invalid_request",
      "This order has no destination pincode, so courier serviceability cannot be checked.",
    );
  }
  return client.serviceability({
    deliveryPostcode: order.pincode,
    cod: paymentMethodFor(order) === "COD",
    weight: env.shiprocket.defaultWeight,
  });
}

/* --------------------------- Documents (on demand) ------------------------ */

/**
 * Shipping label PDF.
 *
 * Generated once and cached on the shipment: Shiprocket returns the same
 * document for a shipment that already has one, so there is no reason to keep
 * asking. Pass `force` to re-fetch after a courier change.
 */
export async function fetchLabel(order: Order, user: Actor, force = false): Promise<string> {
  const shipment = await loadShipment(order.id);
  if (!force && shipment?.labelUrl) return shipment.labelUrl;
  if (!shipment?.shiprocketShipmentId || !shipment.awb) {
    throw new ShiprocketError(
      "invalid_request",
      "A label can only be generated once an AWB has been assigned.",
    );
  }

  const client = await getShiprocketClient(order.storeId);
  const url = await client.generateLabel([shipment.shiprocketShipmentId]);
  await saveShipment(order.id, { labelUrl: url });
  await logActivity({
    user,
    orderId: order.id,
    storeId: order.storeId,
    module: "shipping",
    action: "Shipping label generated",
    details: `AWB ${shipment.awb}`,
  });
  return url;
}

/** Tax invoice PDF for the Shiprocket order. Cached like the label. */
export async function fetchInvoice(order: Order, user: Actor, force = false): Promise<string> {
  const shipment = await loadShipment(order.id);
  if (!force && shipment?.invoiceUrl) return shipment.invoiceUrl;
  if (!shipment?.shiprocketOrderId) {
    throw new ShiprocketError(
      "invalid_request",
      "This order has not been sent to Shiprocket yet, so it has no invoice.",
    );
  }

  const client = await getShiprocketClient(order.storeId);
  const url = await client.printInvoice([shipment.shiprocketOrderId]);
  await saveShipment(order.id, { invoiceUrl: url });
  await logActivity({
    user,
    orderId: order.id,
    storeId: order.storeId,
    module: "shipping",
    action: "Invoice generated",
    details: `Shiprocket order ${shipment.shiprocketOrderId}`,
  });
  return url;
}

/* --------------------------------- Tracking ------------------------------- */

/**
 * Refresh tracking from the courier and mirror the result onto the shipment.
 *
 * An unrecognised courier status leaves `shipmentStatus` untouched rather than
 * guessing — `mapShipmentStatus` returns null for anything it is not sure of.
 */
export async function refreshTracking(order: Order): Promise<TrackingResult> {
  const shipment = await loadShipment(order.id);
  if (!shipment?.awb) {
    throw new ShiprocketError(
      "invalid_request",
      "This shipment has no AWB yet, so there is nothing to track.",
    );
  }

  const client = await getShiprocketClient(order.storeId);
  const tracking = await client.trackByAwb(shipment.awb);

  const set: Record<string, unknown> = { lastTrackedAt: new Date() };
  const mapped = mapShipmentStatus(tracking.currentStatus);
  if (mapped) set.shipmentStatus = mapped;
  if (tracking.trackUrl) set.trackingUrl = tracking.trackUrl;
  if (tracking.expectedDelivery) set.expectedDelivery = tracking.expectedDelivery;
  // Only fill a courier name we do not already have — the assign/awb value is
  // authoritative and matches what the manifest is grouped by.
  if (tracking.courierName && !shipment.courier) set.courier = tracking.courierName;
  await saveShipment(order.id, set);

  return tracking;
}

/* --------------------------------- Manifest ------------------------------- */

export type ManifestDocument = { storeId: number; url: string };

/**
 * Generate the Shiprocket manifest(s) covering a set of CRM orders.
 *
 * Shipments are grouped by store because `manifests/generate` runs against one
 * Shiprocket account: a manifest holding orders from two stores produces two
 * documents, one per account. Orders with no Shiprocket shipment id are skipped
 * rather than failing the whole manifest — they predate the integration.
 */
export async function generateManifestFor(
  orderIds: number[],
): Promise<{ documents: ManifestDocument[]; coveredOrderIds: number[]; skipped: number }> {
  if (!orderIds.length) return { documents: [], coveredOrderIds: [], skipped: 0 };

  const orders = await Orders.find({ _id: { $in: orderIds } })
    .select("storeId")
    .lean();
  const storeByOrder = new Map(orders.map((o) => [o._id as number, o.storeId]));

  const shipments = toApi<Shipment[]>(
    await Shipments.find({ orderId: { $in: orderIds } }).lean(),
  );

  /** storeId → [shiprocket shipment ids], plus the CRM orders they cover. */
  const byStore = new Map<number, { shipmentIds: string[]; orderIds: number[] }>();
  let skipped = 0;
  for (const s of shipments) {
    const storeId = storeByOrder.get(s.orderId);
    if (!s.shiprocketShipmentId || storeId === undefined) {
      skipped += 1;
      continue;
    }
    const bucket = byStore.get(storeId) ?? { shipmentIds: [], orderIds: [] };
    bucket.shipmentIds.push(s.shiprocketShipmentId);
    bucket.orderIds.push(s.orderId);
    byStore.set(storeId, bucket);
  }
  skipped += orderIds.length - shipments.length;

  const documents: ManifestDocument[] = [];
  const coveredOrderIds: number[] = [];
  for (const [storeId, bucket] of byStore) {
    const client = await getShiprocketClient(storeId);
    const url = await client.generateManifest(bucket.shipmentIds);
    documents.push({ storeId, url });
    coveredOrderIds.push(...bucket.orderIds);
    await Shipments.updateMany(
      { orderId: { $in: bucket.orderIds } },
      { $set: { manifestStatus: "generated", manifestUrl: url } },
    );
  }

  return { documents, coveredOrderIds, skipped };
}
