import "./connection";
import { OrderItems, Orders, Stores } from "@db/models";
import type { Store, User } from "@db/schema";
import { env } from "../lib/env";
import { decryptSecret } from "../lib/crypto";
import {
  ShopifyError,
  fetchOrdersPage,
  updatedSinceQuery,
  type ShopifyCredentials,
  type ShopifyOrderNode,
} from "../lib/shopify";
import {
  mapLineItems,
  mapOrder,
  mapInitialStatus,
  missingShippingFields,
  shopifyOwnedStatus,
} from "../lib/shopify-mapping";
import { logActivity } from "../helpers";

/**
 * Pulls real orders from the Shopify Admin API into the CRM.
 *
 * Incremental: each run asks Shopify only for orders updated since the store's
 * `lastSyncedAt`, and that mark is advanced **only** when the whole run
 * succeeds — a failure part-way leaves the mark untouched so the next run
 * re-covers the same window.
 *
 * Idempotent: orders are matched on `(storeId, shopifyOrderId)`, which carries
 * a unique index, so re-importing an order updates it rather than duplicating.
 */

export type SyncResult = {
  imported: number;
  updated: number;
  skipped: number;
  /** Orders imported but not shippable yet — missing address/phone fields. */
  needsInfo: number;
  pages: number;
  truncated: boolean;
  syncedAt: Date;
};

/** A small overlap absorbs clock skew between Shopify and this server. */
const OVERLAP_MS = 60_000;

/**
 * Read a store's decrypted credentials. Kept in one place so the decrypted
 * token has exactly one point of origin, and never leaves this module.
 */
export async function loadCredentials(storeId: number): Promise<ShopifyCredentials> {
  const store = await Stores.findById(storeId).select("+accessTokenEnc").lean();
  if (!store) {
    throw new ShopifyError("shop_not_found", "Store not found");
  }
  if (!store.accessTokenEnc) {
    throw new ShopifyError(
      "invalid_token",
      "This store has no Shopify access token saved. Reconnect it with a valid Admin API token.",
    );
  }
  return { domain: store.domain, accessToken: decryptSecret(store.accessTokenEnc) };
}

/**
 * Window start for this run: the high-water mark, or the initial backfill.
 *
 * Returns `null` when the whole history should be pulled — either because
 * `SHOPIFY_INITIAL_SYNC_DAYS` is 0 (no limit) and this is the first sync.
 */
function windowStart(store: Pick<Store, "lastSyncedAt">): Date | null {
  if (store.lastSyncedAt) {
    return new Date(store.lastSyncedAt.getTime() - OVERLAP_MS);
  }
  const days = env.shopify.initialSyncDays;
  if (days <= 0) return null;
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

/**
 * Write one Shopify order into the CRM.
 *
 * On create the full mapping is applied. On update only Shopify-owned fields
 * are written: `status` is left alone unless Shopify reports a cancellation,
 * so an order already moved through assign → ship → manifest is never dragged
 * backwards by a re-sync.
 */
async function upsertOrder(
  storeId: number,
  node: ShopifyOrderNode,
  actor: User | null,
): Promise<"imported" | "updated"> {
  const mapped = mapOrder(node);
  // Match on the Shopify GID. The `shopifyOrderId` arm catches rows imported
  // before the GID was stored, so an upgrade re-syncs in place rather than
  // duplicating; after one sync every row carries its GID.
  const existing = await Orders.findOne({
    storeId,
    $or: [{ shopifyGid: mapped.shopifyGid }, { shopifyOrderId: mapped.shopifyOrderId }],
  }).lean();

  const items = mapLineItems(node);

  if (!existing) {
    const order = await Orders.create({
      shopifyGid: mapped.shopifyGid,
      shopifyOrderId: mapped.shopifyOrderId,
      shopifyCustomerId: mapped.shopifyCustomerId,
      orderNumber: mapped.orderNumber,
      storeId,
      customerName: mapped.customerName,
      customerPhone: mapped.customerPhone,
      customerEmail: mapped.customerEmail,
      address1: mapped.address1,
      address2: mapped.address2,
      city: mapped.city,
      state: mapped.state,
      pincode: mapped.pincode,
      country: mapped.country,
      orderDate: mapped.orderDate,
      paymentMethod: mapped.paymentMethod,
      paymentStatus: mapped.paymentStatus,
      refundStatus: mapped.refundStatus,
      totalAmount: mapped.totalAmount,
      currencyCode: mapped.currencyCode,
      shopifyFulfillmentStatus: mapped.shopifyFulfillmentStatus,
      status: mapInitialStatus(node),
      cancelReason: mapped.cancelReason,
      cancelledAt: mapped.cancelledAt,
      fulfilledAt: mapped.fulfilledAt,
      addressComplete: mapped.addressComplete,
    });
    const orderId = order._id as number;
    if (items.length) {
      await OrderItems.insertMany(items.map((it) => ({ ...it, orderId })));
    }
    await logActivity({
      user: actor,
      orderId,
      storeId,
      module: "orders",
      action: "Order imported from Shopify",
      newValue: mapped.orderNumber,
      details: mapped.addressComplete
        ? `Shopify order ${mapped.shopifyOrderId} imported`
        : `Shopify order ${mapped.shopifyOrderId} imported — missing ${missingShippingFields(mapped).join(", ")}`,
    });
    return "imported";
  }

  const orderId = existing._id as number;
  const forcedStatus = shopifyOwnedStatus(node, existing.status);
  await Orders.updateOne(
    { _id: orderId },
    {
      $set: {
        shopifyGid: mapped.shopifyGid,
        shopifyOrderId: mapped.shopifyOrderId,
        shopifyCustomerId: mapped.shopifyCustomerId,
        orderNumber: mapped.orderNumber,
        customerName: mapped.customerName,
        customerPhone: mapped.customerPhone,
        customerEmail: mapped.customerEmail,
        address1: mapped.address1,
        address2: mapped.address2,
        city: mapped.city,
        state: mapped.state,
        pincode: mapped.pincode,
        country: mapped.country,
        paymentMethod: mapped.paymentMethod,
        paymentStatus: mapped.paymentStatus,
        refundStatus: mapped.refundStatus,
        totalAmount: mapped.totalAmount,
        currencyCode: mapped.currencyCode,
        shopifyFulfillmentStatus: mapped.shopifyFulfillmentStatus,
        cancelReason: mapped.cancelReason,
        cancelledAt: mapped.cancelledAt,
        addressComplete: mapped.addressComplete,
        ...(forcedStatus ? { status: forcedStatus } : {}),
        updatedAt: new Date(),
      },
    },
  );

  // Line items are owned by Shopify; replace them wholesale. Nothing downstream
  // references an order item by id, so this is safe.
  await OrderItems.deleteMany({ orderId });
  if (items.length) {
    await OrderItems.insertMany(items.map((it) => ({ ...it, orderId })));
  }

  if (forcedStatus === "cancelled") {
    await logActivity({
      user: actor,
      orderId,
      storeId,
      module: "orders",
      action: "Order cancelled",
      prevValue: existing.status,
      newValue: "cancelled",
      details: mapped.cancelReason
        ? `Cancelled on Shopify — ${mapped.cancelReason}`
        : "Cancelled on Shopify",
    });
  }
  return "updated";
}

/**
 * Run a full incremental sync for one store.
 *
 * Throws `ShopifyError` on any API-level failure — the caller is responsible
 * for recording it and for **not** advancing `lastSyncedAt`.
 */
export async function syncStoreOrders(
  store: Pick<Store, "id" | "domain" | "lastSyncedAt">,
  actor: User | null,
): Promise<SyncResult> {
  const creds = await loadCredentials(store.id);
  const since = windowStart(store);
  // No `query` argument at all means "every order in the shop".
  const search = since ? updatedSinceQuery(since) : null;

  let after: string | null = null;
  let pages = 0;
  let imported = 0;
  let updated = 0;
  let skipped = 0;
  let needsInfo = 0;
  let newestSeen: Date | null = null;
  let truncated = false;
  // Orders arrive ascending by updatedAt. Once one is skipped, the high-water
  // mark must stop advancing, otherwise later successes would carry it past the
  // skipped order and the next sync would never see it again.
  let sawSkip = false;

  for (;;) {
    const page = await fetchOrdersPage(creds, search, after);
    pages += 1;

    for (const node of page.nodes) {
      // A node without an id is unusable; count it rather than crashing the run.
      if (!node?.id) {
        skipped += 1;
        sawSkip = true;
        continue;
      }
      try {
        const outcome = await upsertOrder(store.id, node, actor);
        if (outcome === "imported") imported += 1;
        else updated += 1;
        if (!mapOrder(node).addressComplete) needsInfo += 1;

        const nodeUpdated = node.updatedAt ? new Date(node.updatedAt) : null;
        if (!sawSkip && nodeUpdated && !Number.isNaN(nodeUpdated.getTime())) {
          if (!newestSeen || nodeUpdated > newestSeen) newestSeen = nodeUpdated;
        }
      } catch (e) {
        // One malformed order must not abort the whole run; it is reported in
        // the result rather than silently dropped.
        skipped += 1;
        sawSkip = true;
        console.error(
          `[shopify] store ${store.id}: skipped order ${node.id}:`,
          e instanceof Error ? e.message : e,
        );
      }
    }

    if (!page.hasNextPage || !page.endCursor) break;
    // 0 means unlimited — keep going until Shopify says there is no next page.
    const maxPages = env.shopify.maxPagesPerSync;
    if (maxPages > 0 && pages >= maxPages) {
      truncated = true;
      break;
    }
    after = page.endCursor;
  }

  return {
    imported,
    updated,
    skipped,
    needsInfo,
    pages,
    truncated,
    // Advance only as far as data actually seen; if nothing changed, hold the
    // previous mark so a missed order cannot be skipped over. On a full-history
    // run that returned nothing there is nothing older to miss, so `now` is safe.
    syncedAt: newestSeen ?? store.lastSyncedAt ?? since ?? new Date(),
  };
}
