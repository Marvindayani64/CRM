import "dotenv/config";
import { randomBytes } from "crypto";

function required(name: string): string {
  const value = process.env[name];
  if (!value && process.env.NODE_ENV === "production") {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value ?? "";
}

function intVar(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Like `intVar`, but accepts decimals — package weights are fractional (0.5 kg). */
function floatVar(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Like `intVar`, but `0` is a meaningful value meaning "no limit". */
function limitVar(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * The HMAC key for login session tokens.
 *
 * There is deliberately **no hardcoded fallback**: one used to live in
 * `api/session.ts`, which meant anyone with the source could mint a valid
 * session for any user. In production a missing value is fatal; in development
 * a random per-process key is generated instead, so logins simply do not
 * survive a restart.
 */
function sessionSecret(): string {
  const configured = process.env.SESSION_SECRET;
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "Missing required environment variable: SESSION_SECRET. Generate one with `openssl rand -hex 32`.",
    );
  }
  const ephemeral = randomBytes(32).toString("hex");
  console.warn(
    "[env] SESSION_SECRET is not set — using a random key for this process. " +
      "Logins will not survive a restart. Set SESSION_SECRET in .env.",
  );
  return ephemeral;
}

export const env = {
  appId: required("APP_ID"),
  /** Also the key material for encrypting stored credentials — see lib/crypto.ts. */
  appSecret: required("APP_SECRET"),
  isProduction: process.env.NODE_ENV === "production",
  /** MongoDB connection string, e.g. mongodb://127.0.0.1:27017/salwar_crm */
  mongoUri: process.env.MONGODB_URI || required("MONGODB_URI"),

  /** HTTP port for both the Vite dev server and the production server. */
  port: intVar("PORT", 3000),
  /** Signs login session tokens. Never falls back to a constant — see above. */
  sessionSecret: sessionSecret(),
  /** How long a login stays valid. */
  sessionTtlDays: intVar("SESSION_TTL_DAYS", 7),
  /** Max accepted request body size, in megabytes. */
  bodyLimitMb: intVar("BODY_LIMIT_MB", 50),
  /** Password given to the demo users created by `npm run db:seed`. */
  seedPassword: process.env.SEED_PASSWORD || "password123",

  shopify: {
    /**
     * Admin API version, declared once and used for every request. Shopify
     * supports each stable version for at least 12 months; bump this quarterly.
     */
    apiVersion: process.env.SHOPIFY_API_VERSION || "2026-07",
    /**
     * How far back the *first* sync of a newly connected store reaches.
     * `0` means no date filter at all — import the store's entire order history.
     *
     * Note this only removes *our* limit. Shopify's `read_orders` scope still
     * exposes only the last 60 days on a live store; reading older orders
     * requires Shopify to grant `read_all_orders`. Development stores are not
     * subject to that restriction.
     */
    initialSyncDays: limitVar("SHOPIFY_INITIAL_SYNC_DAYS", 0),
    /** Orders requested per page. Kept modest to stay inside the query-cost budget. */
    pageSize: intVar("SHOPIFY_PAGE_SIZE", 25),
    /**
     * Safety stop so a pagination bug can never loop forever.
     * `0` means unlimited — keep paginating until Shopify says there is no more.
     */
    maxPagesPerSync: limitVar("SHOPIFY_MAX_PAGES_PER_SYNC", 0),
    /** Per-request timeout in milliseconds. */
    timeoutMs: intVar("SHOPIFY_TIMEOUT_MS", 20000),
  },

  /**
   * Shiprocket — **global defaults only**.
   *
   * There is deliberately no SHIPROCKET_EMAIL / SHIPROCKET_PASSWORD /
   * SHIPROCKET_PICKUP_LOCATION here. Each CRM store ships from its own
   * Shiprocket account, so those credentials live per store in the
   * `shiprocket_integrations` collection — see `db/schema.ts` and
   * `api/queries/shiprocketConfig.ts`. A single global account would let one
   * store's orders ship on another store's Shiprocket.
   */
  shiprocket: {
    /**
     * Package dimensions (cm) and weight (kg) sent with every shipment. The CRM
     * does not store per-product dimensions yet, so these defaults apply to all
     * orders regardless of store — see `api/lib/shiprocket-mapping.ts`.
     */
    defaultLength: floatVar("SHIPROCKET_DEFAULT_LENGTH", 30),
    defaultBreadth: floatVar("SHIPROCKET_DEFAULT_BREADTH", 25),
    defaultHeight: floatVar("SHIPROCKET_DEFAULT_HEIGHT", 10),
    defaultWeight: floatVar("SHIPROCKET_DEFAULT_WEIGHT", 0.5),
    /** Per-request timeout in milliseconds. */
    timeoutMs: intVar("SHIPROCKET_TIMEOUT_MS", 30000),
  },
};
