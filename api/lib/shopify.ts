import { env } from "./env";

/**
 * Shopify Admin GraphQL API client.
 *
 * REST Admin became a legacy API on 2024-10-01, so everything here speaks
 * GraphQL against `https://{shop}/admin/api/{version}/graphql.json`, with the
 * version declared once in `lib/env.ts`.
 *
 * Every failure is normalised into a `ShopifyError` carrying a message that is
 * safe to show a user. Access tokens are only ever passed in the
 * `X-Shopify-Access-Token` header — they are never logged, never interpolated
 * into a URL, and never included in an error.
 */

export type ShopifyErrorCode =
  | "invalid_token"
  | "insufficient_scope"
  | "shop_not_found"
  | "network"
  | "rate_limited"
  | "graphql"
  | "server"
  | "malformed";

export class ShopifyError extends Error {
  readonly code: ShopifyErrorCode;
  constructor(code: ShopifyErrorCode, message: string) {
    super(message);
    this.name = "ShopifyError";
    this.code = code;
  }
}

/* ------------------------------ Shop domain ------------------------------- */

/**
 * Normalise user input to a bare `store-name.myshopify.com`.
 * Accepts a full URL, a trailing slash, mixed case, or just the handle.
 */
export function normalizeShopDomain(input: string): string {
  let d = input.trim().toLowerCase();
  d = d.replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.+$/, "");
  if (d && !d.includes(".")) d = `${d}.myshopify.com`;
  return d;
}

const SHOP_DOMAIN_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

export function isValidShopDomain(domain: string): boolean {
  return SHOP_DOMAIN_RE.test(domain);
}

/* ------------------------------ GraphQL core ------------------------------ */

export type ShopifyCredentials = { domain: string; accessToken: string };

type GraphQLResponse<T> = {
  data?: T;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
  extensions?: {
    cost?: {
      requestedQueryCost: number;
      actualQueryCost: number;
      throttleStatus: {
        maximumAvailable: number;
        currentlyAvailable: number;
        restoreRate: number;
      };
    };
  };
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function endpoint(domain: string): string {
  return `https://${domain}/admin/api/${env.shopify.apiVersion}/graphql.json`;
}

/**
 * Execute one GraphQL operation, retrying on rate limiting and transient
 * server/network faults. Returns `data`, or throws a `ShopifyError`.
 */
export async function shopifyGraphQL<T>(
  creds: ShopifyCredentials,
  query: string,
  variables: Record<string, unknown> = {},
  attempt = 1,
): Promise<T> {
  const MAX_ATTEMPTS = 4;

  let res: Response;
  try {
    res = await fetch(endpoint(creds.domain), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": creds.accessToken,
        Accept: "application/json",
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(env.shopify.timeoutMs),
    });
  } catch (e) {
    const cause = e as { name?: string; code?: string };
    if (cause?.name === "TimeoutError" || cause?.name === "AbortError") {
      throw new ShopifyError("network", "Shopify did not respond in time. Please try again.");
    }
    // DNS failure is the usual symptom of a mistyped shop domain.
    throw new ShopifyError(
      "network",
      `Could not reach ${creds.domain}. Check the store domain and your internet connection.`,
    );
  }

  if (res.status === 401 || res.status === 403) {
    throw new ShopifyError(
      "invalid_token",
      "Invalid Shopify Admin API token. Generate a new token in the store admin and reconnect.",
    );
  }
  if (res.status === 404) {
    throw new ShopifyError(
      "shop_not_found",
      `Shopify has no store at ${creds.domain}, or the Admin API is not enabled for it.`,
    );
  }
  if (res.status === 429) {
    if (attempt >= MAX_ATTEMPTS) {
      throw new ShopifyError("rate_limited", "Shopify rate limit reached. Try the sync again shortly.");
    }
    const retryAfter = Number.parseFloat(res.headers.get("Retry-After") ?? "2");
    await sleep((Number.isFinite(retryAfter) ? retryAfter : 2) * 1000);
    return shopifyGraphQL<T>(creds, query, variables, attempt + 1);
  }
  if (res.status >= 500) {
    if (attempt >= MAX_ATTEMPTS) {
      throw new ShopifyError("server", `Shopify returned a server error (${res.status}). Try again later.`);
    }
    await sleep(500 * 2 ** (attempt - 1));
    return shopifyGraphQL<T>(creds, query, variables, attempt + 1);
  }
  if (!res.ok) {
    throw new ShopifyError("server", `Shopify request failed with status ${res.status}.`);
  }

  let body: GraphQLResponse<T>;
  try {
    body = (await res.json()) as GraphQLResponse<T>;
  } catch {
    throw new ShopifyError("malformed", "Shopify returned a response that could not be parsed.");
  }

  if (body.errors?.length) {
    const first = body.errors[0];
    const code = first.extensions?.code;
    if (code === "THROTTLED") {
      if (attempt >= MAX_ATTEMPTS) {
        throw new ShopifyError("rate_limited", "Shopify rate limit reached. Try the sync again shortly.");
      }
      await sleep(1000 * attempt);
      return shopifyGraphQL<T>(creds, query, variables, attempt + 1);
    }
    if (code === "ACCESS_DENIED" || /access denied|not approved/i.test(first.message)) {
      throw new ShopifyError(
        "insufficient_scope",
        `Shopify denied access: ${first.message}. Check the app's Admin API scopes (read_orders is required).`,
      );
    }
    throw new ShopifyError("graphql", `Shopify rejected the request: ${first.message}`);
  }

  if (!body.data) {
    throw new ShopifyError("malformed", "Shopify returned an empty response.");
  }

  // Cost-based leaky bucket: pause when the remaining budget is nearly spent so
  // the next page does not come straight back as THROTTLED.
  const throttle = body.extensions?.cost?.throttleStatus;
  const requested = body.extensions?.cost?.requestedQueryCost ?? 0;
  if (throttle && throttle.currentlyAvailable < requested * 2) {
    const deficit = requested * 2 - throttle.currentlyAvailable;
    const waitMs = Math.min(5000, Math.ceil((deficit / Math.max(throttle.restoreRate, 1)) * 1000));
    if (waitMs > 0) await sleep(waitMs);
  }

  return body.data;
}

/* ---------------------------- Connection check ---------------------------- */

const SHOP_QUERY = /* GraphQL */ `
  query CrmVerifyConnection {
    shop {
      name
      myshopifyDomain
    }
  }
`;

export type ShopIdentity = { name: string; myshopifyDomain: string };

/** Prove the domain and token are real. Throws `ShopifyError` if they are not. */
export async function verifyShopConnection(creds: ShopifyCredentials): Promise<ShopIdentity> {
  const data = await shopifyGraphQL<{ shop: ShopIdentity | null }>(creds, SHOP_QUERY);
  if (!data.shop?.myshopifyDomain) {
    throw new ShopifyError("malformed", "Shopify did not return any store details for this token.");
  }
  return data.shop;
}

/* -------------------------------- Orders ---------------------------------- */

const ORDERS_QUERY = /* GraphQL */ `
  query CrmSyncOrders($first: Int!, $after: String, $query: String) {
    orders(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        id
        name
        createdAt
        updatedAt
        cancelledAt
        cancelReason
        email
        phone
        note
        tags
        currencyCode
        displayFinancialStatus
        displayFulfillmentStatus
        paymentGatewayNames
        totalPriceSet {
          shopMoney {
            amount
            currencyCode
          }
        }
        customer {
          id
          displayName
          firstName
          lastName
          email
          phone
        }
        shippingAddress {
          name
          address1
          address2
          city
          province
          provinceCode
          zip
          country
          phone
        }
        billingAddress {
          name
          address1
          address2
          city
          province
          provinceCode
          zip
          country
          phone
        }
        lineItems(first: 50) {
          nodes {
            id
            title
            quantity
            sku
            variantTitle
            image {
              url
            }
            originalUnitPriceSet {
              shopMoney {
                amount
              }
            }
            variant {
              id
              selectedOptions {
                name
                value
              }
            }
          }
        }
      }
    }
  }
`;

type Money = { amount: string; currencyCode?: string } | null;
type MoneyBag = { shopMoney: Money } | null;

export type ShopifyAddress = {
  name: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  province: string | null;
  provinceCode: string | null;
  zip: string | null;
  country: string | null;
  phone: string | null;
} | null;

export type ShopifyLineItem = {
  id: string;
  title: string | null;
  quantity: number | null;
  sku: string | null;
  variantTitle: string | null;
  image: { url: string | null } | null;
  originalUnitPriceSet: MoneyBag;
  variant: { id: string; selectedOptions: Array<{ name: string; value: string }> | null } | null;
};

export type ShopifyOrderNode = {
  id: string;
  name: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  email: string | null;
  phone: string | null;
  note: string | null;
  tags: string[] | null;
  currencyCode: string | null;
  displayFinancialStatus: string | null;
  displayFulfillmentStatus: string | null;
  paymentGatewayNames: string[] | null;
  totalPriceSet: MoneyBag;
  customer: {
    id: string;
    displayName: string | null;
    firstName: string | null;
    lastName: string | null;
    email: string | null;
    phone: string | null;
  } | null;
  shippingAddress: ShopifyAddress;
  billingAddress: ShopifyAddress;
  lineItems: { nodes: ShopifyLineItem[] } | null;
};

export type OrdersPage = {
  nodes: ShopifyOrderNode[];
  hasNextPage: boolean;
  endCursor: string | null;
};

/**
 * Fetch one page of orders matching `searchQuery` (Shopify search syntax).
 * Pass `null` to apply no filter at all — every order in the shop.
 */
export async function fetchOrdersPage(
  creds: ShopifyCredentials,
  searchQuery: string | null,
  after: string | null,
): Promise<OrdersPage> {
  const data = await shopifyGraphQL<{
    orders: {
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
      nodes: ShopifyOrderNode[];
    } | null;
  }>(creds, ORDERS_QUERY, {
    first: env.shopify.pageSize,
    after,
    query: searchQuery,
  });

  if (!data.orders) {
    throw new ShopifyError("malformed", "Shopify returned no orders payload.");
  }
  return {
    nodes: data.orders.nodes ?? [],
    hasNextPage: Boolean(data.orders.pageInfo?.hasNextPage),
    endCursor: data.orders.pageInfo?.endCursor ?? null,
  };
}

/**
 * Shopify's search syntax for "changed since". An overlap is applied by the
 * caller so nothing is lost to clock skew — the importer is idempotent, so
 * re-seeing an order is harmless.
 */
export function updatedSinceQuery(since: Date): string {
  return `updated_at:>'${since.toISOString()}'`;
}
