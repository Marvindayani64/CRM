import { ShiprocketIntegrations, Stores, toApi } from "@db/models";
import type { ShiprocketIntegration } from "@db/schema";
import { decryptSecret } from "../lib/crypto";
import {
  createShiprocketAuthClient,
  createShiprocketClient,
  resetShiprocketAuth,
  ShiprocketError,
  type ShiprocketAccount,
  type ShiprocketAuthClient,
  type ShiprocketClient,
  type ShiprocketCredentials,
} from "../lib/shiprocket";

/**
 * Resolving a CRM store to its own Shiprocket account.
 *
 * This is the single place credentials are decrypted, and the only path from a
 * `storeId` to a usable Shiprocket client. Every shipping call goes through
 * `getShiprocketClient(storeId)`, so an order can only ever be shipped on the
 * account belonging to the store it came from.
 */

/** The integration as the client may see it — no email, no password. */
export type PublicShiprocketIntegration = {
  id: number;
  storeId: number;
  emailMasked: string;
  pickupLocation: string;
  pickupPincode: string | null;
  status: ShiprocketIntegration["status"];
  lastVerifiedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * Strip an integration down to what may cross the tRPC boundary.
 *
 * `email` and `passwordEnc` are already `select: false`, so they are normally
 * absent; this rebuilds the object field by field rather than deleting keys, so
 * a future schema addition cannot leak by default.
 */
export function toPublicIntegration(
  doc: ShiprocketIntegration | null,
): PublicShiprocketIntegration | null {
  if (!doc) return null;
  return {
    id: doc.id,
    storeId: doc.storeId,
    emailMasked: doc.emailMasked,
    pickupLocation: doc.pickupLocation,
    pickupPincode: doc.pickupPincode,
    status: doc.status,
    lastVerifiedAt: doc.lastVerifiedAt,
    lastError: doc.lastError,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/** The integration for a store, without secrets. Null when none is configured. */
export async function loadPublicIntegration(
  storeId: number,
): Promise<PublicShiprocketIntegration | null> {
  const doc = toApi<ShiprocketIntegration | null>(
    await ShiprocketIntegrations.findOne({ storeId }).lean(),
  );
  return toPublicIntegration(doc);
}

/**
 * Load and decrypt one store's Shiprocket login, plus the raw integration row.
 *
 * Throws `not_configured` rather than falling back to any other account — there
 * is deliberately no default. The returned object is server-side only.
 */
async function loadIntegrationWithSecrets(
  storeId: number,
): Promise<{ credentials: ShiprocketCredentials; pickupLocation: string; pickupPincode: string | null }> {
  const doc = await ShiprocketIntegrations.findOne({ storeId })
    .select("+email +passwordEnc")
    .lean();

  if (!doc) {
    const store = await Stores.findById(storeId).select("name").lean();
    throw new ShiprocketError(
      "not_configured",
      `No Shiprocket account is connected to ${store?.name ?? "this store"}. Add one in the store's settings before shipping its orders.`,
    );
  }
  if (doc.status === "disabled") {
    throw new ShiprocketError(
      "not_configured",
      "This store's Shiprocket account is disabled. Re-enable it in the store's settings.",
    );
  }
  if (!doc.email || !doc.passwordEnc) {
    throw new ShiprocketError(
      "not_configured",
      "This store's Shiprocket credentials are incomplete. Re-enter them in the store's settings.",
    );
  }

  let password: string;
  try {
    password = decryptSecret(doc.passwordEnc);
  } catch {
    // The underlying message mentions APP_SECRET but never the ciphertext.
    throw new ShiprocketError(
      "not_configured",
      "This store's saved Shiprocket password could not be decrypted — it was encrypted with a different APP_SECRET. Re-enter it in the store's settings.",
    );
  }

  return {
    credentials: { storeId, email: doc.email, password },
    pickupLocation: doc.pickupLocation,
    pickupPincode: doc.pickupPincode ?? null,
  };
}

/** One store's full shipping account — credentials and pickup address. */
export async function loadShiprocketAccount(storeId: number): Promise<ShiprocketAccount> {
  const { credentials, pickupLocation, pickupPincode } =
    await loadIntegrationWithSecrets(storeId);
  return { ...credentials, pickupLocation, pickupPincode };
}

/** Just the login, for the calls that do not involve a pickup address. */
export async function loadShiprocketCredentials(
  storeId: number,
): Promise<ShiprocketCredentials> {
  return (await loadIntegrationWithSecrets(storeId)).credentials;
}

/**
 * A Shiprocket client bound to one store's account.
 *
 * The token cache inside the client module is keyed by `storeId`, so two stores
 * hold two independent tokens and a 401 on one refreshes only that one.
 */
export async function getShiprocketClient(storeId: number): Promise<ShiprocketClient> {
  return createShiprocketClient(await loadShiprocketAccount(storeId));
}

/**
 * A login-only client for a saved account — enough to re-prove the credentials
 * and to read the account's pickup addresses back, neither of which depends on
 * which pickup address the store currently ships from.
 */
export async function getShiprocketAuthClient(storeId: number): Promise<ShiprocketAuthClient> {
  return createShiprocketAuthClient(await loadShiprocketCredentials(storeId));
}

/**
 * Build a client from credentials that have not been saved yet, so the settings
 * form can prove them before anything is written — the same "verify before
 * write" rule the Shopify connect flow follows.
 */
export function clientForCandidate(candidate: ShiprocketAccount): ShiprocketClient {
  return createShiprocketClient(candidate);
}

/**
 * The same, for a login with no pickup address chosen yet: the connect flow
 * proves the credentials and then asks the account which pickup addresses it
 * has, so nothing has to be typed in by hand.
 */
export function authClientForCandidate(candidate: ShiprocketCredentials): ShiprocketAuthClient {
  return createShiprocketAuthClient(candidate);
}

/** Forget a store's cached token — call whenever its credentials change. */
export function forgetShiprocketToken(storeId: number): void {
  resetShiprocketAuth(storeId);
}
