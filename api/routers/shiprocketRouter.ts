import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, authedProc, roleProc } from "../auth";
import "../queries/connection";
import { ShiprocketIntegrations, Stores, toApi } from "@db/models";
import type { ShiprocketIntegration } from "@db/schema";
import { logActivity } from "../helpers";
import { encryptSecret, maskEmail } from "../lib/crypto";
import { choosePickupAddress, ShiprocketError, type ShiprocketPickupAddress } from "../lib/shiprocket";
import {
  authClientForCandidate,
  forgetShiprocketToken,
  getShiprocketAuthClient,
  loadPublicIntegration,
  toPublicIntegration,
} from "../queries/shiprocketConfig";

/**
 * Per-store Shiprocket account configuration.
 *
 * Each connected Shopify store ships from its own Shiprocket account, so these
 * procedures are all scoped by `storeId`. Credentials go **in** through
 * `save` and never come back out: every response here is built by
 * `toPublicIntegration`, which carries a masked email and no password at all.
 *
 * Like the Shopify connect flow, credentials are proven against the live API
 * before anything is written — a saved integration is one that actually logged
 * in at least once.
 */

function toTrpcError(e: unknown): TRPCError {
  if (e instanceof ShiprocketError) {
    const code =
      e.code === "invalid_credentials" || e.code === "auth_failed"
        ? "UNAUTHORIZED"
        : e.code === "not_configured"
          ? "PRECONDITION_FAILED"
          : e.code === "rate_limited"
            ? "TOO_MANY_REQUESTS"
            : "BAD_REQUEST";
    return new TRPCError({ code, message: e.message });
  }
  if (e instanceof TRPCError) return e;
  console.error("[shiprocket] unexpected error:", e);
  return new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: "Something went wrong talking to Shiprocket. Please try again.",
  });
}

async function requireStore(storeId: number) {
  const store = await Stores.findById(storeId).select("name").lean();
  if (!store) throw new TRPCError({ code: "NOT_FOUND", message: "Store not found" });
  return store;
}

export const shiprocketRouter = router({
  /**
   * This store's Shiprocket configuration, or null. Safe for any signed-in
   * user: no email, no password, no token.
   */
  byStore: authedProc
    .input(z.object({ storeId: z.number() }))
    .query(async ({ input }) => loadPublicIntegration(input.storeId)),

  /**
   * Connect (or re-connect) a Shiprocket account to one store.
   *
   * The API user's email and password are the whole of it. They are verified
   * against Shiprocket's login API first, so an integration row only ever
   * exists for a login that worked — and the pickup address the store ships
   * from is then read back *from that account* rather than typed in, which is
   * what stops a nickname that exists in no Shiprocket account from being
   * saved and only failing later, at the first shipment.
   */
  save: roleProc("admin", "manager")
    .input(
      z.object({
        storeId: z.number(),
        email: z.string().trim().email("Enter the Shiprocket API user's email address"),
        password: z.string().min(6, "Enter the Shiprocket API user's password"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const store = await requireStore(input.storeId);
      const existing = await ShiprocketIntegrations.findOne({ storeId: input.storeId }).lean();

      // Prove the credentials belong to a real Shiprocket account before
      // writing them. This also warms that store's token cache.
      let addresses: ShiprocketPickupAddress[];
      try {
        const candidate = authClientForCandidate({
          storeId: input.storeId,
          email: input.email,
          password: input.password,
        });
        await candidate.verify();
        addresses = await candidate.listPickupAddresses();
      } catch (e) {
        throw toTrpcError(e);
      }

      /*
       * Re-connecting keeps whichever pickup address this store was already
       * shipping from, as long as the account still has it — swapping a
       * warehouse is `setPickup`'s job, not a side effect of re-entering a
       * password.
       */
      const pickup = choosePickupAddress(addresses, existing?.pickupLocation ?? null);
      if (!pickup) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "These credentials work, but this Shiprocket account has no pickup address. Add one in Shiprocket under Settings → Company → Pickup Addresses, then connect again.",
        });
      }

      const now = new Date();

      await ShiprocketIntegrations.findOneAndUpdate(
        { storeId: input.storeId },
        {
          $set: {
            email: input.email,
            emailMasked: maskEmail(input.email),
            passwordEnc: encryptSecret(input.password),
            pickupLocation: pickup.nickname,
            pickupPincode: pickup.pincode,
            status: "active",
            lastVerifiedAt: now,
            lastError: null,
            updatedAt: now,
          },
        },
        { upsert: true, setDefaultsOnInsert: true },
      );

      // The password may have changed; a token minted for the old one must not
      // be reused. (The client also fingerprints credentials as a second guard.)
      forgetShiprocketToken(input.storeId);

      await logActivity({
        user: ctx.user,
        storeId: input.storeId,
        module: "stores",
        action: existing ? "Shiprocket account updated" : "Shiprocket account connected",
        newValue: maskEmail(input.email),
        details: `${store.name} → pickup "${pickup.nickname}"`,
      });

      return loadPublicIntegration(input.storeId);
    }),

  /**
   * The pickup addresses registered in this store's Shiprocket account, read
   * live. Reference data only — no credentials, and it books nothing.
   */
  pickupAddresses: roleProc("admin", "manager")
    .input(z.object({ storeId: z.number() }))
    .query(async ({ input }) => {
      try {
        const client = await getShiprocketAuthClient(input.storeId);
        return await client.listPickupAddresses();
      } catch (e) {
        throw toTrpcError(e);
      }
    }),

  /**
   * Point this store at a different pickup address on the same account.
   *
   * The nickname is matched against what the account actually has, so the
   * stored value is always one Shiprocket will accept as `pickup_location`,
   * and its pincode comes along with it.
   */
  setPickup: roleProc("admin", "manager")
    .input(z.object({ storeId: z.number(), pickupLocation: z.string().trim().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const existing = await ShiprocketIntegrations.findOne({ storeId: input.storeId }).lean();
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "This store has no Shiprocket account configured",
        });
      }

      let addresses: ShiprocketPickupAddress[];
      try {
        const client = await getShiprocketAuthClient(input.storeId);
        addresses = await client.listPickupAddresses();
      } catch (e) {
        throw toTrpcError(e);
      }

      const pickup = addresses.find(
        (a) => a.nickname.toLowerCase() === input.pickupLocation.toLowerCase(),
      );
      if (!pickup) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `"${input.pickupLocation}" is not a pickup address on this Shiprocket account.`,
        });
      }

      const now = new Date();
      await ShiprocketIntegrations.updateOne(
        { storeId: input.storeId },
        {
          $set: {
            pickupLocation: pickup.nickname,
            pickupPincode: pickup.pincode,
            lastError: null,
            updatedAt: now,
          },
        },
      );

      await logActivity({
        user: ctx.user,
        storeId: input.storeId,
        module: "stores",
        action: "Shiprocket pickup address changed",
        prevValue: existing.pickupLocation,
        newValue: pickup.nickname,
      });

      return loadPublicIntegration(input.storeId);
    }),

  /** Re-prove the stored credentials still work. */
  test: roleProc("admin", "manager")
    .input(z.object({ storeId: z.number() }))
    .mutation(async ({ input }) => {
      const now = new Date();
      try {
        const client = await getShiprocketAuthClient(input.storeId);
        await client.verify();
      } catch (e) {
        const err = toTrpcError(e);
        await ShiprocketIntegrations.updateOne(
          { storeId: input.storeId },
          { $set: { lastError: err.message.slice(0, 500), updatedAt: now } },
        );
        throw err;
      }
      await ShiprocketIntegrations.updateOne(
        { storeId: input.storeId },
        { $set: { lastVerifiedAt: now, lastError: null, updatedAt: now } },
      );
      return { ok: true as const, verifiedAt: now };
    }),

  /** Disable or re-enable a store's Shiprocket account without deleting it. */
  toggleStatus: roleProc("admin")
    .input(z.object({ storeId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const doc = toApi<ShiprocketIntegration | null>(
        await ShiprocketIntegrations.findOne({ storeId: input.storeId }).lean(),
      );
      if (!doc) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "This store has no Shiprocket account configured",
        });
      }
      const next = doc.status === "active" ? "disabled" : "active";
      await ShiprocketIntegrations.updateOne(
        { storeId: input.storeId },
        { $set: { status: next, updatedAt: new Date() } },
      );
      forgetShiprocketToken(input.storeId);
      await logActivity({
        user: ctx.user,
        storeId: input.storeId,
        module: "stores",
        action: next === "active" ? "Shiprocket account enabled" : "Shiprocket account disabled",
        prevValue: doc.status,
        newValue: next,
      });
      return toPublicIntegration({ ...doc, status: next });
    }),

  /** Remove the account entirely. Orders already shipped keep their ids. */
  remove: roleProc("admin")
    .input(z.object({ storeId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const doc = await ShiprocketIntegrations.findOne({ storeId: input.storeId }).lean();
      if (!doc) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "This store has no Shiprocket account configured",
        });
      }
      await ShiprocketIntegrations.deleteOne({ storeId: input.storeId });
      forgetShiprocketToken(input.storeId);
      await logActivity({
        user: ctx.user,
        storeId: input.storeId,
        module: "stores",
        action: "Shiprocket account removed",
        prevValue: doc.emailMasked,
      });
      return { ok: true as const };
    }),
});
