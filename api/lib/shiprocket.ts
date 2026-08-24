import { createHash } from "crypto";
import { env } from "./env";

/**
 * Shiprocket API client — one account per CRM store.
 *
 * Speaks the documented v1 external API at `https://apiv2.shiprocket.in`:
 * authentication, create order, courier serviceability, AWB assignment, pickup,
 * manifest, label, invoice and tracking. Webhooks are not handled here — the
 * app receives no inbound HTTP.
 *
 * There is no global Shiprocket account. Every call is made through a client
 * built from one store's credentials, and login tokens are cached *per store*,
 * so an order belonging to store A can never be shipped on store B's account
 * or with store B's token. See `api/queries/shiprocketConfig.ts` for where
 * those credentials are loaded and decrypted.
 *
 * Credentials and tokens are never logged, never interpolated into a URL, and
 * never included in an error message or a tRPC response.
 */

const BASE_URL = "https://apiv2.shiprocket.in/v1/external";

export type ShiprocketErrorCode =
  /** No Shiprocket account is configured for this store. */
  | "not_configured"
  /** Login was rejected — wrong email/password, or the API user is disabled. */
  | "invalid_credentials"
  /** A token existed but Shiprocket rejected it, and re-login did not help. */
  | "auth_failed"
  /** 422 — Shiprocket refused the payload (bad address, unknown pickup location…). */
  | "invalid_request"
  /** Shiprocket already has an order with this `order_id`. */
  | "duplicate"
  | "rate_limited"
  | "network"
  | "server"
  | "malformed";

export class ShiprocketError extends Error {
  readonly code: ShiprocketErrorCode;
  constructor(code: ShiprocketErrorCode, message: string) {
    super(message);
    this.name = "ShiprocketError";
    this.code = code;
  }
}

/* --------------------------------- Account -------------------------------- */

/**
 * The login for one store's Shiprocket account, already decrypted. Server-side
 * only — this object must never be returned from a router or serialised to the
 * client.
 *
 * This is all that connecting a store needs: everything else about the account
 * — including which pickup addresses it has — is read back from Shiprocket
 * once these credentials have logged in.
 */
export type ShiprocketCredentials = {
  storeId: number;
  email: string;
  password: string;
};

/**
 * A store's credentials plus the pickup address shipments go out from. Required
 * for the shipping calls; `createShiprocketClient` refuses to build a client
 * without a pickup nickname.
 */
export type ShiprocketAccount = ShiprocketCredentials & {
  /** Pickup nickname registered in *this* account. */
  pickupLocation: string;
  /**
   * Pincode of that pickup address. Shiprocket's serviceability check needs a
   * pickup *postcode*, but ties pickup to the nickname above, so it cannot be
   * derived from it. Read from the account's pickup address when connecting.
   */
  pickupPincode: string | null;
};

/**
 * Identifies a credential set without retaining it. A cached token is only
 * reused when the fingerprint still matches, so editing a store's Shiprocket
 * email or password cannot silently keep shipping on the old account.
 */
function fingerprint(account: ShiprocketCredentials): string {
  return createHash("sha256")
    .update(`${account.storeId}\u0000${account.email}\u0000${account.password}`)
    .digest("hex");
}

/* --------------------------- Token cache (per store) ---------------------- */

/**
 * Shiprocket documents the login token as valid for 240 hours. There is no
 * expiry field in the response, so the deadline is computed from that constant
 * and refreshed early — a token that expires mid-request costs a retry.
 */
const TOKEN_TTL_MS = 240 * 60 * 60 * 1000;
const REFRESH_MARGIN_MS = 6 * 60 * 60 * 1000;

type CachedToken = { token: string; expiresAt: number; fingerprint: string };

/** storeId → that store's token. Never a single shared entry. */
const tokens = new Map<number, CachedToken>();
/** storeId → in-flight login, so concurrent Ship clicks mint one token. */
const inFlightLogins = new Map<number, Promise<string>>();

/**
 * Drop cached tokens. Called when a store's Shiprocket credentials change, and
 * by tests. With no argument, clears every store.
 */
export function resetShiprocketAuth(storeId?: number): void {
  if (storeId === undefined) {
    tokens.clear();
    inFlightLogins.clear();
    return;
  }
  tokens.delete(storeId);
  inFlightLogins.delete(storeId);
}

/** True when a usable token is cached for this store. Never exposes the token. */
export function hasCachedToken(storeId: number): boolean {
  const entry = tokens.get(storeId);
  return Boolean(entry && entry.expiresAt > Date.now());
}

type LoginResponse = {
  token?: string;
  first_name?: string;
  last_name?: string;
  email?: string;
  company_id?: number;
};

async function login(account: ShiprocketCredentials): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ email: account.email, password: account.password }),
      signal: AbortSignal.timeout(env.shiprocket.timeoutMs),
    });
  } catch (e) {
    throw networkError(e, "Shiprocket did not respond in time. Please try again.");
  }

  const body = await readJson<LoginResponse>(res);

  if (res.status === 401 || res.status === 403) {
    throw new ShiprocketError(
      "invalid_credentials",
      // `describe` reads Shiprocket's own message; it never echoes the password.
      describe(body) ??
        "Shiprocket rejected this store's API credentials. Check them in the store's Shiprocket settings.",
    );
  }
  if (res.status === 429) {
    throw new ShiprocketError("rate_limited", "Shiprocket rate limit reached during login. Try again shortly.");
  }
  if (!res.ok) {
    throw new ShiprocketError("server", `Shiprocket login failed with status ${res.status}.`);
  }
  if (!body?.token) {
    throw new ShiprocketError("malformed", "Shiprocket login succeeded but returned no token.");
  }

  tokens.set(account.storeId, {
    token: body.token,
    expiresAt: Date.now() + TOKEN_TTL_MS - REFRESH_MARGIN_MS,
    fingerprint: fingerprint(account),
  });
  // Deliberately no token, email or password in this line.
  console.log(`[shiprocket] store ${account.storeId}: authenticated; token cached`);
  return body.token;
}

/** A valid bearer token for this store, logging in only when the cache is cold. */
async function getToken(account: ShiprocketCredentials, forceRefresh = false): Promise<string> {
  const { storeId } = account;
  const print = fingerprint(account);

  if (forceRefresh) {
    tokens.delete(storeId);
    inFlightLogins.delete(storeId);
  }

  const cached = tokens.get(storeId);
  // The fingerprint check is what makes a credential change take effect: a
  // token minted for the old email/password is not reused for the new one.
  if (cached && cached.expiresAt > Date.now() && cached.fingerprint === print) {
    return cached.token;
  }
  if (cached && cached.fingerprint !== print) tokens.delete(storeId);

  const running = inFlightLogins.get(storeId);
  if (running) return running;

  const attempt = login(account).finally(() => {
    inFlightLogins.delete(storeId);
  });
  inFlightLogins.set(storeId, attempt);
  return attempt;
}

/* -------------------------------- Requests -------------------------------- */

async function readJson<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function networkError(e: unknown, timeoutMessage: string): ShiprocketError {
  const cause = e as { name?: string };
  if (cause?.name === "TimeoutError" || cause?.name === "AbortError") {
    return new ShiprocketError("network", timeoutMessage);
  }
  return new ShiprocketError(
    "network",
    "Could not reach Shiprocket. Check the server's internet connection.",
  );
}

type ErrorBody = {
  message?: string;
  /** 422 responses carry per-field messages. */
  errors?: Record<string, string[] | string> | string;
  status_code?: number;
};

/** Shiprocket's own explanation, flattened to one readable line. */
function describe(body: unknown): string | null {
  const b = body as ErrorBody | null;
  if (!b) return null;
  const parts: string[] = [];
  if (typeof b.message === "string" && b.message.trim()) parts.push(b.message.trim());
  if (typeof b.errors === "string" && b.errors.trim()) {
    parts.push(b.errors.trim());
  } else if (b.errors && typeof b.errors === "object") {
    for (const value of Object.values(b.errors)) {
      const text = Array.isArray(value) ? value.join(" ") : String(value);
      if (text.trim()) parts.push(text.trim());
    }
  }
  const joined = [...new Set(parts)].join(" · ");
  return joined || null;
}

/**
 * One authenticated call on a specific store's account. On a 401 that store's
 * token is refreshed once and the request replayed — covering a token revoked
 * or expired earlier than the documented 240 hours. Only the one store's token
 * is discarded; other stores keep theirs. The Authorization header is never
 * logged.
 */
async function request<T>(
  account: ShiprocketCredentials,
  path: string,
  init: { method: "POST" | "GET"; body?: unknown; query?: Record<string, string | number> },
  isRetry = false,
): Promise<T> {
  const token = await getToken(account, isRetry);

  const search = init.query
    ? `?${new URLSearchParams(
        Object.entries(init.query).map(([k, v]) => [k, String(v)] as [string, string]),
      ).toString()}`
    : "";

  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}${search}`, {
      method: init.method,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(env.shiprocket.timeoutMs),
    });
  } catch (e) {
    throw networkError(
      e,
      "Shiprocket did not respond in time. The shipment may not have been created — check the Shiprocket panel before retrying.",
    );
  }

  const body = await readJson<unknown>(res);

  if ((res.status === 401 || res.status === 403) && !isRetry) {
    return request<T>(account, path, init, true);
  }
  if (res.status === 401 || res.status === 403) {
    throw new ShiprocketError(
      "auth_failed",
      describe(body) ?? "Shiprocket rejected the API token even after re-authenticating.",
    );
  }
  if (res.status === 429) {
    throw new ShiprocketError("rate_limited", "Shiprocket rate limit reached. Try again shortly.");
  }
  if (res.status === 422 || res.status === 400) {
    const detail = describe(body);
    const code: ShiprocketErrorCode =
      detail && /already (been )?(taken|exists)|duplicate/i.test(detail) ? "duplicate" : "invalid_request";
    throw new ShiprocketError(code, detail ?? `Shiprocket rejected the request (HTTP ${res.status}).`);
  }
  if (res.status >= 500) {
    throw new ShiprocketError("server", `Shiprocket returned a server error (${res.status}). Try again later.`);
  }
  if (!res.ok) {
    throw new ShiprocketError("server", describe(body) ?? `Shiprocket request failed with status ${res.status}.`);
  }
  if (body === null) {
    throw new ShiprocketError("malformed", "Shiprocket returned a response that could not be parsed.");
  }
  return body as T;
}

/* ------------------------------ Create order ------------------------------ */

export type ShiprocketOrderItem = {
  name: string;
  sku: string;
  units: number;
  selling_price: number;
};

/** The documented `orders/create/adhoc` request body. */
export type ShiprocketOrderPayload = {
  order_id: string;
  order_date: string;
  pickup_location: string;
  billing_customer_name: string;
  billing_last_name: string;
  billing_address: string;
  billing_address_2: string;
  billing_city: string;
  billing_pincode: string;
  billing_state: string;
  billing_country: string;
  billing_email: string;
  billing_phone: string;
  shipping_is_billing: boolean;
  shipping_customer_name: string;
  shipping_last_name: string;
  shipping_address: string;
  shipping_address_2: string;
  shipping_city: string;
  shipping_pincode: string;
  shipping_state: string;
  shipping_email: string;
  shipping_phone: string;
  shipping_country: string;
  order_items: ShiprocketOrderItem[];
  payment_method: "COD" | "Prepaid";
  sub_total: number;
  length: number;
  breadth: number;
  height: number;
  weight: number;
};

/**
 * The documented `orders/create/adhoc` response.
 *
 * `awb_code`, `courier_company_id` and `courier_name` are present but empty at
 * this stage: an AWB only exists after `courier/assign/awb`, which is Phase 3.
 */
export type ShiprocketCreateOrderResponse = {
  order_id: number | string;
  channel_order_id?: string;
  shipment_id: number | string;
  status?: string;
  status_code?: number;
  onboarding_completed_now?: number;
  awb_code?: string | null;
  courier_company_id?: number | string | null;
  courier_name?: string | null;
};

/** Blank, "null" and 0 all mean "not assigned yet" in Shiprocket's responses. */
function nonEmpty(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text || text === "0" || text.toLowerCase() === "null") return null;
  return text;
}

export type CreatedShiprocketOrder = {
  shiprocketOrderId: string;
  shiprocketShipmentId: string;
  status: string | null;
  /** Populated only once Phase 3 assigns an AWB — null here, never faked. */
  awb: string | null;
  courier: string | null;
};

/* ----------------------------- Serviceability ----------------------------- */

export type CourierOption = {
  /** Shiprocket's `courier_company_id` — what `assign/awb` accepts. */
  courierId: string;
  courierName: string;
  /** Freight charge quoted for this parcel, when Shiprocket returns one. */
  rate: number | null;
  /** Estimated delivery date, as Shiprocket phrases it. */
  etd: string | null;
  estimatedDeliveryDays: string | null;
  /** True for the courier Shiprocket itself recommends for this route. */
  recommended: boolean;
};

type ServiceabilityResponse = {
  status?: number;
  data?: {
    available_courier_companies?: Array<{
      courier_company_id?: number | string;
      courier_name?: string;
      rate?: number | string;
      etd?: string;
      estimated_delivery_days?: string | number;
    }>;
    recommended_courier_company_id?: number | string | null;
    shiprocket_recommended_courier_id?: number | string | null;
  };
};

/* ---------------------------- Pickup addresses ---------------------------- */

/**
 * One pickup address as registered in a Shiprocket account (Settings → Company
 * → Pickup Addresses). Read-only reference data: nothing here is a secret, so
 * these may be shown in the CRM so a store can be pointed at the right
 * warehouse without anyone retyping the nickname.
 */
export type ShiprocketPickupAddress = {
  /** The nickname Shiprocket's order API expects as `pickup_location`. */
  nickname: string;
  pincode: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  /** True for the address Shiprocket marks as this account's primary. */
  primary: boolean;
};

type PickupAddressesResponse = {
  data?: {
    shipping_address?: unknown;
    data?: unknown;
  };
  shipping_address?: unknown;
};

type RawPickupAddress = {
  pickup_location?: string | null;
  pin_code?: string | number | null;
  pincode?: string | number | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  is_primary_location?: number | boolean | null;
  status?: number | string | null;
};

/**
 * GET /v1/external/settings/company/pickup — every pickup address on this
 * account.
 *
 * Shiprocket has moved this payload around between accounts (sometimes
 * `data.shipping_address`, sometimes `data.data`), so all the documented shapes
 * are accepted rather than trusting one. Entries without a nickname are dropped:
 * the nickname is the only part the order API can actually use.
 */
async function fetchPickupAddresses(
  account: ShiprocketCredentials,
): Promise<ShiprocketPickupAddress[]> {
  const body = await request<PickupAddressesResponse>(account, "/settings/company/pickup", {
    method: "GET",
  });

  const candidates = [body?.data?.shipping_address, body?.data?.data, body?.shipping_address];
  const rows = (candidates.find((c) => Array.isArray(c)) ?? []) as RawPickupAddress[];

  const addresses = rows
    .map((row): ShiprocketPickupAddress | null => {
      const nickname = nonEmpty(row.pickup_location);
      if (!nickname) return null;
      return {
        nickname,
        pincode: nonEmpty(row.pin_code) ?? nonEmpty(row.pincode),
        address: nonEmpty(row.address),
        city: nonEmpty(row.city),
        state: nonEmpty(row.state),
        primary: row.is_primary_location === 1 || row.is_primary_location === true,
      };
    })
    .filter((a): a is ShiprocketPickupAddress => a !== null);

  // Two accounts can legitimately use the same nickname, but one account cannot:
  // a duplicate means the same address listed twice by the API.
  const seen = new Set<string>();
  return addresses.filter((a) => {
    const key = a.nickname.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The pickup address a freshly connected store should ship from: the one
 * Shiprocket marks primary, else the only one, else the first listed.
 *
 * Returns null for an account with no pickup address at all — nothing can be
 * shipped from such an account, and the caller reports that rather than saving
 * an integration that cannot create an order.
 */
export function choosePickupAddress(
  addresses: ShiprocketPickupAddress[],
  preferredNickname?: string | null,
): ShiprocketPickupAddress | null {
  if (addresses.length === 0) return null;
  if (preferredNickname) {
    const kept = addresses.find(
      (a) => a.nickname.toLowerCase() === preferredNickname.trim().toLowerCase(),
    );
    if (kept) return kept;
  }
  return addresses.find((a) => a.primary) ?? addresses[0];
}

/* ------------------------------ AWB assignment ---------------------------- */

type AssignAwbResponse = {
  awb_assign_status?: number;
  response?: {
    data?: {
      awb_code?: string | null;
      courier_company_id?: number | string | null;
      courier_name?: string | null;
      shipment_id?: number | string | null;
      order_id?: number | string | null;
      applied_weight?: number | null;
    };
  };
  message?: string;
};

export type AssignedAwb = {
  awb: string;
  courierId: string | null;
  courierName: string | null;
};

/* --------------------------------- Pickup --------------------------------- */

type PickupResponse = {
  pickup_status?: number;
  response?: {
    pickup_scheduled_date?: string | null;
    pickup_token_number?: string | null;
    status?: number | string | null;
    data?: unknown;
  };
  message?: string;
};

export type ScheduledPickup = {
  scheduledDate: string | null;
  tokenNumber: string | null;
  /** True when Shiprocket said a pickup was already booked for this shipment. */
  alreadyScheduled: boolean;
};

/* ------------------------- Manifest / label / invoice --------------------- */

type ManifestResponse = { status?: number; manifest_url?: string | null; message?: string };
type LabelResponse = { label_created?: number; label_url?: string | null; response?: string };
type InvoiceResponse = { is_invoice_created?: boolean; invoice_url?: string | null };

/* -------------------------------- Tracking -------------------------------- */

type TrackResponse = {
  tracking_data?: {
    track_status?: number;
    shipment_status?: number | string;
    shipment_track?: Array<{
      current_status?: string | null;
      courier_name?: string | null;
      delivered_date?: string | null;
      pickup_date?: string | null;
      edd?: string | null;
      destination?: string | null;
    }>;
    shipment_track_activities?: Array<{
      date?: string | null;
      status?: string | null;
      activity?: string | null;
      location?: string | null;
    }>;
    track_url?: string | null;
    error?: string | null;
  };
};

export type TrackingActivity = {
  date: string | null;
  status: string | null;
  activity: string | null;
  location: string | null;
};

export type TrackingResult = {
  currentStatus: string | null;
  courierName: string | null;
  trackUrl: string | null;
  deliveredDate: string | null;
  expectedDelivery: string | null;
  activities: TrackingActivity[];
};

/**
 * Shiprocket's free-text `current_status` mapped onto the CRM's shipment status
 * enum. Anything unrecognised returns null — meaning "no confident mapping" —
 * so the caller leaves the stored status alone rather than guessing.
 */
export function mapShipmentStatus(
  currentStatus: string | null,
): "created" | "pickup_scheduled" | "in_transit" | "out_for_delivery" | "delivered" | null {
  if (!currentStatus) return null;
  const s = currentStatus.toLowerCase();
  // Order matters: "out for delivery" must beat the "delivery" substring.
  if (s.includes("out for delivery")) return "out_for_delivery";
  if (s.includes("delivered")) return "delivered";
  if (s.includes("pickup scheduled") || s.includes("pickup generated")) return "pickup_scheduled";
  if (
    s.includes("in transit") ||
    s.includes("shipped") ||
    s.includes("picked up") ||
    s.includes("out for pickup") ||
    s.includes("reached")
  ) {
    return "in_transit";
  }
  return null;
}

/* --------------------------------- Client --------------------------------- */

/**
 * A client that only knows a store's login — enough to prove the credentials
 * and to read back what the account contains, which is what the connect flow
 * needs before any pickup address is known.
 */
export type ShiprocketAuthClient = {
  readonly storeId: number;
  /** Prove the credentials work. Returns nothing sensitive. */
  verify(): Promise<{ ok: true; cached: boolean }>;
  /** GET /v1/external/settings/company/pickup — read-only; books nothing. */
  listPickupAddresses(): Promise<ShiprocketPickupAddress[]>;
};

/**
 * A Shiprocket client bound to exactly one store's account. Every method
 * authenticates as that store and uses that store's pickup location.
 */
export type ShiprocketClient = ShiprocketAuthClient & {
  readonly pickupLocation: string;
  /** POST /v1/external/orders/create/adhoc */
  createOrder(payload: ShiprocketOrderPayload): Promise<CreatedShiprocketOrder>;
  /**
   * GET /v1/external/courier/serviceability/ — which couriers will carry this
   * parcel, and which one Shiprocket recommends. Read-only: books nothing.
   */
  serviceability(params: {
    deliveryPostcode: string;
    cod: boolean;
    weight: number;
  }): Promise<{ couriers: CourierOption[]; recommendedCourierId: string | null }>;
  /**
   * POST /v1/external/courier/assign/awb — books real courier capacity.
   * Must run at most once per shipment; the caller enforces that.
   */
  assignAwb(shiprocketShipmentId: string, courierId?: string | null): Promise<AssignedAwb>;
  /** POST /v1/external/courier/generate/pickup — books the courier collection. */
  generatePickup(shiprocketShipmentIds: string[]): Promise<ScheduledPickup>;
  /** POST /v1/external/manifests/generate — the manifest PDF for these shipments. */
  generateManifest(shiprocketShipmentIds: string[]): Promise<string>;
  /** POST /v1/external/courier/generate/label — the shipping label PDF. */
  generateLabel(shiprocketShipmentIds: string[]): Promise<string>;
  /** POST /v1/external/orders/print/invoice — the tax invoice PDF. */
  printInvoice(shiprocketOrderIds: string[]): Promise<string>;
  /** GET /v1/external/courier/track/awb/{awb} — read-only courier tracking. */
  trackByAwb(awb: string): Promise<TrackingResult>;
};

/**
 * A login-only client. Used by the connect flow, which has an email and a
 * password and nothing else — the pickup address is discovered through it.
 */
export function createShiprocketAuthClient(account: ShiprocketCredentials): ShiprocketAuthClient {
  if (!account.email || !account.password) {
    throw new ShiprocketError(
      "not_configured",
      "This store has no Shiprocket credentials saved. Add them in the store's settings.",
    );
  }

  return {
    storeId: account.storeId,

    async verify() {
      const wasCached = hasCachedToken(account.storeId);
      await getToken(account);
      return { ok: true as const, cached: wasCached };
    },

    listPickupAddresses: () => fetchPickupAddresses(account),
  };
}

export function createShiprocketClient(account: ShiprocketAccount): ShiprocketClient {
  const auth = createShiprocketAuthClient(account);
  if (!account.pickupLocation) {
    throw new ShiprocketError(
      "not_configured",
      "This store has no Shiprocket pickup location saved. Add the pickup nickname from that Shiprocket account in the store's settings.",
    );
  }

  return {
    ...auth,
    pickupLocation: account.pickupLocation,

    async createOrder(payload) {
      const body = await request<ShiprocketCreateOrderResponse>(
        account,
        "/orders/create/adhoc",
        { method: "POST", body: payload },
      );

      const shiprocketOrderId = nonEmpty(body?.order_id);
      const shiprocketShipmentId = nonEmpty(body?.shipment_id);
      if (!shiprocketOrderId || !shiprocketShipmentId) {
        throw new ShiprocketError(
          "malformed",
          "Shiprocket accepted the order but returned no order/shipment id. Check the Shiprocket panel before retrying.",
        );
      }

      return {
        shiprocketOrderId,
        shiprocketShipmentId,
        status: nonEmpty(body?.status),
        awb: nonEmpty(body?.awb_code),
        courier: nonEmpty(body?.courier_name),
      };
    },

    async serviceability({ deliveryPostcode, cod, weight }) {
      if (!account.pickupPincode) {
        throw new ShiprocketError(
          "not_configured",
          "This store has no Shiprocket pickup pincode saved, which the courier serviceability check needs. Add it in the store's settings.",
        );
      }

      const body = await request<ServiceabilityResponse>(account, "/courier/serviceability/", {
        method: "GET",
        query: {
          pickup_postcode: account.pickupPincode,
          delivery_postcode: deliveryPostcode,
          cod: cod ? 1 : 0,
          weight,
        },
      });

      const recommendedCourierId =
        nonEmpty(body?.data?.recommended_courier_company_id) ??
        nonEmpty(body?.data?.shiprocket_recommended_courier_id);

      const couriers = (body?.data?.available_courier_companies ?? [])
        .map((c): CourierOption | null => {
          const courierId = nonEmpty(c.courier_company_id);
          const courierName = nonEmpty(c.courier_name);
          // A quote with no id cannot be booked, so it is dropped rather than
          // shown as an option that would fail on selection.
          if (!courierId || !courierName) return null;
          const rate = Number(c.rate);
          return {
            courierId,
            courierName,
            rate: Number.isFinite(rate) ? rate : null,
            etd: nonEmpty(c.etd),
            estimatedDeliveryDays: nonEmpty(c.estimated_delivery_days),
            recommended: courierId === recommendedCourierId,
          };
        })
        .filter((c): c is CourierOption => c !== null);

      return { couriers, recommendedCourierId };
    },

    async assignAwb(shiprocketShipmentId, courierId) {
      const payload: Record<string, unknown> = { shipment_id: shiprocketShipmentId };
      // Omitted, Shiprocket assigns the courier it recommends for the route.
      if (courierId) payload.courier_id = courierId;

      const body = await request<AssignAwbResponse>(account, "/courier/assign/awb", {
        method: "POST",
        body: payload,
      });

      const data = body?.response?.data;
      const awb = nonEmpty(data?.awb_code);
      if (!awb) {
        /*
         * Shiprocket reports "no courier could be assigned" as HTTP 200 with
         * `awb_assign_status: 0` and a message, so a missing AWB here is a
         * real failure even though the transport succeeded. Never invent one.
         */
        throw new ShiprocketError(
          "invalid_request",
          describe(body) ??
            "Shiprocket did not assign an AWB for this shipment. Check courier serviceability for the destination pincode, and that the account has sufficient balance.",
        );
      }

      return {
        awb,
        courierId: nonEmpty(data?.courier_company_id),
        courierName: nonEmpty(data?.courier_name),
      };
    },

    async generatePickup(shiprocketShipmentIds) {
      let body: PickupResponse;
      try {
        body = await request<PickupResponse>(account, "/courier/generate/pickup", {
          method: "POST",
          body: { shipment_id: shiprocketShipmentIds },
        });
      } catch (e) {
        /*
         * Shiprocket rejects a second pickup request for the same shipment with
         * a 4xx rather than returning the existing booking. That is not a
         * failure — the pickup we wanted already exists — so it is reported as
         * success with no new date, keeping the step idempotent.
         */
        if (e instanceof ShiprocketError && /already.*(pickup|scheduled|queue)/i.test(e.message)) {
          return { scheduledDate: null, tokenNumber: null, alreadyScheduled: true };
        }
        throw e;
      }

      return {
        scheduledDate: nonEmpty(body?.response?.pickup_scheduled_date),
        tokenNumber: nonEmpty(body?.response?.pickup_token_number),
        alreadyScheduled: false,
      };
    },

    async generateManifest(shiprocketShipmentIds) {
      const body = await request<ManifestResponse>(account, "/manifests/generate", {
        method: "POST",
        body: { shipment_id: shiprocketShipmentIds },
      });
      const url = nonEmpty(body?.manifest_url);
      if (!url) {
        throw new ShiprocketError(
          "invalid_request",
          describe(body) ?? "Shiprocket did not return a manifest document for these shipments.",
        );
      }
      return url;
    },

    async generateLabel(shiprocketShipmentIds) {
      const body = await request<LabelResponse>(account, "/courier/generate/label", {
        method: "POST",
        body: { shipment_id: shiprocketShipmentIds },
      });
      const url = nonEmpty(body?.label_url);
      if (!url) {
        throw new ShiprocketError(
          "invalid_request",
          describe(body) ?? "Shiprocket did not return a label. An AWB must be assigned first.",
        );
      }
      return url;
    },

    async printInvoice(shiprocketOrderIds) {
      const body = await request<InvoiceResponse>(account, "/orders/print/invoice", {
        method: "POST",
        body: { ids: shiprocketOrderIds },
      });
      const url = nonEmpty(body?.invoice_url);
      if (!url) {
        throw new ShiprocketError(
          "invalid_request",
          describe(body) ?? "Shiprocket did not return an invoice for this order.",
        );
      }
      return url;
    },

    async trackByAwb(awb) {
      const body = await request<TrackResponse>(
        account,
        `/courier/track/awb/${encodeURIComponent(awb)}`,
        { method: "GET" },
      );

      /*
       * An AWB the courier has not scanned yet comes back as HTTP 200 with an
       * empty `shipment_track`. That is not an error — there is simply nothing
       * to report — so it yields a result with null fields rather than throwing.
       */
      const data = body?.tracking_data;
      const head = data?.shipment_track?.[0];

      return {
        currentStatus: nonEmpty(head?.current_status),
        courierName: nonEmpty(head?.courier_name),
        trackUrl: nonEmpty(data?.track_url),
        deliveredDate: nonEmpty(head?.delivered_date),
        expectedDelivery: nonEmpty(head?.edd),
        activities: (data?.shipment_track_activities ?? []).map((a) => ({
          date: nonEmpty(a.date),
          status: nonEmpty(a.status),
          activity: nonEmpty(a.activity),
          location: nonEmpty(a.location),
        })),
      };
    },
  };
}
