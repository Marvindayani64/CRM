import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, authedProc, roleProc } from "../auth";
import "../queries/connection";
import { Orders, Stores, toApi } from "@db/models";
import type { PublicStore, StoreRow } from "@db/rows";
import type { Store, User } from "@db/schema";
import { logActivity } from "../helpers";
import { decryptSecret, encryptSecret, maskSecret } from "../lib/crypto";
import {
  ShopifyError,
  isValidShopDomain,
  normalizeShopDomain,
  verifyShopConnection,
} from "../lib/shopify";
import { syncStoreOrders } from "../queries/shopifySync";

/**
 * Shopify store management.
 *
 * A store is only ever marked `connected` after Shopify itself answers a
 * `{ shop { name myshopifyDomain } }` query with the supplied token. The token
 * is encrypted at rest and never leaves the server — only `apiKeyMasked`
 * (`shpat_••••1234`) is returned to the client.
 */

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

/** Never leak a raw driver/stack message to the UI. */
function toTrpcError(e: unknown): TRPCError {
  if (e instanceof ShopifyError) {
    const code =
      e.code === "invalid_token" || e.code === "insufficient_scope"
        ? "UNAUTHORIZED"
        : e.code === "shop_not_found"
          ? "NOT_FOUND"
          : e.code === "rate_limited"
            ? "TOO_MANY_REQUESTS"
            : "BAD_REQUEST";
    return new TRPCError({ code, message: e.message });
  }
  if (e instanceof TRPCError) return e;
  console.error("[stores] unexpected error:", e);
  return new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: "Something went wrong talking to Shopify. Please try again.",
  });
}

const accessTokenInput = z
  .string()
  .trim()
  .min(10, "That does not look like an Admin API access token — paste the shpat_… value from the store admin");

/**
 * The token field on an *existing* store: blank means "keep the saved token".
 *
 * An empty string is normalised to `undefined` before validation, so leaving
 * the field alone is a no-op rather than a length error — and, crucially, never
 * writes an empty token over a working one.
 */
const optionalAccessTokenInput = z
  .string()
  .trim()
  .optional()
  .refine((v) => v === undefined || v === "" || v.length >= 10, {
    message:
      "That does not look like an Admin API access token — paste the shpat_… value from the store admin",
  })
  .transform((v) => (v ? v : undefined));

/** Validate + normalise a shop domain, or throw a helpful error. */
function requireShopDomain(raw: string): string {
  const domain = normalizeShopDomain(raw);
  if (!isValidShopDomain(domain)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Enter the store's permanent domain, e.g. your-store.myshopify.com",
    });
  }
  return domain;
}

export const storeRouter = router({
  list: authedProc.query(async () => {
    // `accessTokenEnc` is `select: false`, so it is absent here by construction.
    const all = toApi<Store[]>(await Stores.find().sort({ _id: 1 }).lean());
    const today = startOfToday();

    // One grouped pass per metric beats N queries per store.
    const totals = await Orders.aggregate<{
      _id: number;
      total: number;
      revenue: number;
      todayOrders: number;
      activeOrders: number;
    }>([
      {
        $group: {
          _id: "$storeId",
          total: { $sum: 1 },
          revenue: {
            $sum: { $cond: [{ $ne: ["$status", "cancelled"] }, "$totalAmount", 0] },
          },
          todayOrders: { $sum: { $cond: [{ $gte: ["$orderDate", today] }, 1, 0] } },
          activeOrders: { $sum: { $cond: [{ $ne: ["$status", "cancelled"] }, 1, 0] } },
        },
      },
    ]);
    const byStore = new Map(totals.map((t) => [t._id, t]));

    return all.map((s): StoreRow => {
      const t = byStore.get(s.id);
      return {
        ...s,
        totalOrders: t?.total ?? 0,
        todayOrders: t?.todayOrders ?? 0,
        revenue: Number(t?.revenue ?? 0),
        activeOrders: t?.activeOrders ?? 0,
      };
    });
  }),

  /**
   * Connect a Shopify store. The token is verified against the live Admin API
   * *before* anything is written, so a store row only ever exists for a
   * credential that actually worked.
   */
  create: roleProc("admin", "manager")
    .input(
      z.object({
        name: z.string().trim().min(2, "Enter a name for this store"),
        domain: z.string().trim().min(3, "Enter the store's .myshopify.com domain"),
        accessToken: accessTokenInput,
        logoColor: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/, "Pick a store colour")
          .default("#0ea5e9"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const domain = requireShopDomain(input.domain);

      const existing = await Stores.findOne({ domain }).lean();
      if (existing) {
        throw new TRPCError({ code: "CONFLICT", message: "This store is already connected" });
      }

      let shop;
      try {
        shop = await verifyShopConnection({ domain, accessToken: input.accessToken });
      } catch (e) {
        throw toTrpcError(e);
      }

      // Shopify is the authority on its own permanent domain.
      const canonicalDomain = normalizeShopDomain(shop.myshopifyDomain) || domain;
      if (canonicalDomain !== domain) {
        const clash = await Stores.findOne({ domain: canonicalDomain }).lean();
        if (clash) {
          throw new TRPCError({ code: "CONFLICT", message: "This store is already connected" });
        }
      }

      const store = await Stores.create({
        name: input.name,
        domain: canonicalDomain,
        shopName: shop.name,
        apiKeyMasked: maskSecret(input.accessToken),
        accessTokenEnc: encryptSecret(input.accessToken),
        logoColor: input.logoColor,
        status: "connected",
        lastSyncAt: null,
        lastSyncedAt: null,
      });
      const id = store._id as number;

      await logActivity({
        user: ctx.user,
        storeId: id,
        module: "stores",
        action: "Shopify store connected",
        newValue: canonicalDomain,
        details: `Verified against Shopify as "${shop.name}"`,
      });

      return {
        ...toApi<PublicStore>(await Stores.findById(id).lean()),
        shopName: shop.name,
      };
    }),

  update: roleProc("admin", "manager")
    .input(
      z.object({
        id: z.number(),
        name: z.string().trim().min(2, "Enter a name for this store"),
        logoColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Pick a store colour"),
        /** Optional: supply a fresh token to re-authenticate a broken store. */
        accessToken: optionalAccessTokenInput,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // `+accessTokenEnc` only to test for presence — the value is never read
      // here and never returned.
      const store = await Stores.findById(input.id).select("+accessTokenEnc").lean();
      if (!store) throw new TRPCError({ code: "NOT_FOUND", message: "Store not found" });

      /*
       * A store that already has a token may be edited without re-entering it:
       * the field is left blank and the stored token is untouched. A store with
       * no token has nothing to keep, so one must be supplied — saving would
       * otherwise leave a store that cannot talk to Shopify at all.
       */
      if (!input.accessToken && !store.accessTokenEnc) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This store has no Shopify Admin API token saved. Paste a valid token to reconnect it.",
        });
      }

      const set: Record<string, unknown> = { name: input.name, logoColor: input.logoColor };

      if (input.accessToken) {
        let shop;
        try {
          shop = await verifyShopConnection({
            domain: store.domain,
            accessToken: input.accessToken,
          });
        } catch (e) {
          throw toTrpcError(e);
        }
        set.accessTokenEnc = encryptSecret(input.accessToken);
        set.apiKeyMasked = maskSecret(input.accessToken);
        set.shopName = shop.name;
        set.status = "connected";
        set.lastSyncError = null;
      }

      await Stores.updateOne({ _id: input.id }, { $set: set });
      await logActivity({
        user: ctx.user,
        storeId: input.id,
        module: "stores",
        action: input.accessToken ? "Shopify API token replaced" : "Store settings updated",
        prevValue: store.name,
        newValue: input.name,
      });
      return { ok: true, reauthenticated: Boolean(input.accessToken) };
    }),

  /**
   * Disable a store, or re-enable it. Re-enabling re-verifies the stored token
   * so `connected` keeps meaning "Shopify answered".
   */
  toggleStatus: roleProc("admin")
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const store = await Stores.findById(input.id).select("+accessTokenEnc").lean();
      if (!store) throw new TRPCError({ code: "NOT_FOUND", message: "Store not found" });

      if (store.status === "connected") {
        await Stores.updateOne({ _id: input.id }, { $set: { status: "disabled" } });
        await logActivity({
          user: ctx.user,
          storeId: input.id,
          module: "stores",
          action: "Shopify store disconnected",
          prevValue: store.status,
          newValue: "disabled",
        });
        return { ok: true, status: "disabled" as const };
      }

      if (!store.accessTokenEnc) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "No Shopify token saved for this store — edit it and supply a new one.",
        });
      }
      try {
        const shop = await verifyShopConnection({
          domain: store.domain,
          accessToken: decryptSecret(store.accessTokenEnc),
        });
        await Stores.updateOne(
          { _id: input.id },
          { $set: { status: "connected", shopName: shop.name, lastSyncError: null } },
        );
      } catch (e) {
        await Stores.updateOne({ _id: input.id }, { $set: { status: "error" } });
        throw toTrpcError(e);
      }
      await logActivity({
        user: ctx.user,
        storeId: input.id,
        module: "stores",
        action: "Shopify store reconnected",
        prevValue: store.status,
        newValue: "connected",
      });
      return { ok: true, status: "connected" as const };
    }),

  /**
   * Sync Now — pulls real orders from the Shopify Admin API.
   *
   * `full: true` ignores the stored high-water mark and re-reads the store's
   * entire history. Needed after a mapping fix, since orders skipped by an
   * earlier run sit behind the cursor and would otherwise never be retried.
   * Safe to run any time: the importer is idempotent.
   */
  syncNow: roleProc("admin", "manager", "operations")
    .input(z.object({ id: z.number(), full: z.boolean().default(false) }))
    .mutation(async ({ ctx, input }) => {
      const store = toApi<PublicStore>(await Stores.findById(input.id).lean());
      if (!store) throw new TRPCError({ code: "NOT_FOUND", message: "Store not found" });
      if (store.status === "disabled") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Store is disabled. Reconnect it first.",
        });
      }

      await logActivity({
        user: ctx.user,
        storeId: store.id,
        module: "stores",
        action: input.full ? "Shopify full re-sync started" : "Shopify sync started",
        newValue: store.domain,
      });

      try {
        const result = await syncStoreOrders(
          input.full ? { ...store, lastSyncedAt: null } : store,
          ctx.user as User,
        );

        // Only a fully successful run advances the high-water mark.
        await Stores.updateOne(
          { _id: store.id },
          {
            $set: {
              lastSyncAt: new Date(),
              lastSyncedAt: result.syncedAt,
              lastSyncError: null,
              status: "connected",
            },
          },
        );

        await logActivity({
          user: ctx.user,
          storeId: store.id,
          module: "stores",
          action: "Shopify sync completed",
          details:
            `${result.imported} imported, ${result.updated} updated, ` +
            `${result.needsInfo} needing address info, ${result.skipped} skipped ` +
            `across ${result.pages} page(s) from ${store.domain}`,
        });

        return {
          imported: result.imported,
          updated: result.updated,
          needsInfo: result.needsInfo,
          skipped: result.skipped,
          pages: result.pages,
          truncated: result.truncated,
          shopDomain: store.domain,
        };
      } catch (e) {
        const err = toTrpcError(e);
        await Stores.updateOne(
          { _id: store.id },
          {
            $set: {
              lastSyncAt: new Date(),
              lastSyncError: err.message.slice(0, 500),
              // A dead credential is a store-level problem, not a one-off.
              ...(e instanceof ShopifyError &&
              (e.code === "invalid_token" || e.code === "insufficient_scope")
                ? { status: "error" }
                : {}),
            },
          },
        );
        await logActivity({
          user: ctx.user,
          storeId: store.id,
          module: "stores",
          action: "Shopify sync failed",
          details: err.message.slice(0, 250),
        });
        throw err;
      }
    }),
});
