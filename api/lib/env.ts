import "dotenv/config";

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

/** Like `intVar`, but `0` is a meaningful value meaning "no limit". */
function limitVar(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export const env = {
  appId: required("APP_ID"),
  /** Also the key material for encrypting stored credentials — see lib/crypto.ts. */
  appSecret: required("APP_SECRET"),
  isProduction: process.env.NODE_ENV === "production",
  /** MongoDB connection string, e.g. mongodb://127.0.0.1:27017/salwar_crm */
  mongoUri: process.env.MONGODB_URI || required("MONGODB_URI"),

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
};
