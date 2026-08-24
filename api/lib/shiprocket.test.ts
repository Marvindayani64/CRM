import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildShiprocketOrderPayload,
  externalOrderId,
  formatOrderDate,
  paymentMethodFor,
  splitName,
} from "./shiprocket-mapping";
import type { Order, OrderItem } from "@db/schema";
/*
 * Type-only. The *value* must come from the dynamically imported module — each
 * test re-imports it via `vi.resetModules()` to get a cold token cache, and a
 * statically imported class would be a different identity for `toBeInstanceOf`.
 */
import type { ShiprocketError as SrError } from "./shiprocket";

/**
 * Shiprocket Phase 1 (per-store auth + token caching), Phase 2 (create order)
 * and Phase 3 (serviceability + AWB assignment). `fetch` is stubbed throughout
 * — no test here reaches the network, creates a real Shiprocket order, or books
 * real courier capacity.
 */

/* ------------------------------- Fixtures --------------------------------- */

const STORE_A = 1;
const STORE_B = 2;

const ACCOUNT_A = {
  storeId: STORE_A,
  email: "store-a@example.com",
  password: "password-for-store-a",
  pickupLocation: "Ahmedabad Warehouse",
  pickupPincode: "380015",
};
const ACCOUNT_B = {
  storeId: STORE_B,
  email: "store-b@example.com",
  password: "password-for-store-b",
  pickupLocation: "Mumbai Warehouse",
  pickupPincode: "400001",
};

function order(overrides: Partial<Order> = {}): Order {
  return {
    id: 42,
    shopifyOrderId: "9049351225650",
    shopifyGid: "gid://shopify/Order/9049351225650",
    orderNumber: "#EE-1001",
    storeId: STORE_A,
    shopifyCustomerId: "gid://shopify/Customer/1",
    customerName: "Priya Nair",
    customerPhone: "9810010002",
    customerEmail: "priya@example.com",
    address1: "12 Residency Road",
    address2: "Near Brigade Tower",
    city: "Bengaluru",
    state: "Karnataka",
    pincode: "560025",
    country: "India",
    orderDate: new Date(2026, 7, 21, 14, 5),
    paymentMethod: "prepaid",
    paymentStatus: "paid",
    refundStatus: "none",
    totalAmount: 2499,
    currencyCode: "INR",
    shopifyFulfillmentStatus: "UNFULFILLED",
    status: "new",
    assignedToId: null,
    assignedAt: null,
    assignedById: null,
    cancelReason: null,
    cancelledAt: null,
    fulfilledAt: null,
    addressComplete: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

const items: OrderItem[] = [
  {
    id: 1,
    orderId: 42,
    productName: "Anarkali Suit",
    sku: "AS-001",
    size: "M",
    color: "Maroon",
    quantity: 2,
    price: 1249.5,
    imageUrl: null,
  },
];

const opts = {
  pickupLocation: "Ahmedabad Warehouse",
  pkg: { length: 30, breadth: 25, height: 10, weight: 0.5 },
};

/* -------------------------------- Mapping --------------------------------- */

describe("shiprocket order mapping", () => {
  it("formats the order date as Shiprocket's YYYY-MM-DD HH:mm, not ISO-8601", () => {
    expect(formatOrderDate(new Date(2026, 7, 21, 9, 5))).toBe("2026-08-21 09:05");
  });

  it("splits a display name on the last space", () => {
    expect(splitName("Priya Nair")).toEqual({ first: "Priya", last: "Nair" });
    expect(splitName("Anand Kumar Singh")).toEqual({ first: "Anand Kumar", last: "Singh" });
  });

  it("leaves the last name empty for a single-word name rather than repeating it", () => {
    expect(splitName("Madonna")).toEqual({ first: "Madonna", last: "" });
    expect(splitName("   ")).toEqual({ first: "", last: "" });
  });

  it("makes order_id globally unique — two stores can both have #1001", () => {
    const a = externalOrderId({ id: 7, orderNumber: "#1001" });
    const b = externalOrderId({ id: 9, orderNumber: "#1001" });
    expect(a).toBe("1001-7");
    expect(b).toBe("1001-9");
    expect(a).not.toBe(b);
  });

  it("maps COD from either the payment status or the gateway name", () => {
    expect(paymentMethodFor({ paymentStatus: "cod", paymentMethod: "prepaid" })).toBe("COD");
    expect(paymentMethodFor({ paymentStatus: "paid", paymentMethod: "Cash on Delivery" })).toBe("COD");
    expect(paymentMethodFor({ paymentStatus: "paid", paymentMethod: "razorpay" })).toBe("Prepaid");
  });

  it("builds the documented payload from real order data", () => {
    const p = buildShiprocketOrderPayload(order(), items, opts);
    expect(p).toMatchObject({
      order_id: "EE-1001-42",
      order_date: "2026-08-21 14:05",
      pickup_location: "Ahmedabad Warehouse",
      billing_customer_name: "Priya",
      billing_last_name: "Nair",
      billing_address: "12 Residency Road",
      billing_address_2: "Near Brigade Tower",
      billing_city: "Bengaluru",
      billing_pincode: "560025",
      billing_state: "Karnataka",
      billing_country: "India",
      billing_email: "priya@example.com",
      billing_phone: "9810010002",
      shipping_is_billing: true,
      payment_method: "Prepaid",
      sub_total: 2499,
      length: 30,
      breadth: 25,
      height: 10,
      weight: 0.5,
    });
    expect(p.order_items).toEqual([
      { name: "Anarkali Suit", sku: "AS-001", units: 2, selling_price: 1249.5 },
    ]);
  });

  it("sends empty strings, never invented values, for absent optional fields", () => {
    const p = buildShiprocketOrderPayload(order({ customerEmail: null, address2: null }), items, opts);
    expect(p.billing_email).toBe("");
    expect(p.billing_address_2).toBe("");
    expect(p.shipping_email).toBe("");
    // Nothing anywhere in the payload looks like a placeholder.
    expect(JSON.stringify(p)).not.toMatch(/N\/A|PENDING|000000/);
  });

  it("mirrors billing into shipping — the CRM stores one consignee address", () => {
    const p = buildShiprocketOrderPayload(order(), items, opts);
    expect(p.shipping_address).toBe(p.billing_address);
    expect(p.shipping_pincode).toBe(p.billing_pincode);
    expect(p.shipping_phone).toBe(p.billing_phone);
  });

  it("takes the pickup location from the caller, so each store sends its own", () => {
    const a = buildShiprocketOrderPayload(order({ storeId: STORE_A }), items, {
      ...opts,
      pickupLocation: "Ahmedabad Warehouse",
    });
    const b = buildShiprocketOrderPayload(order({ storeId: STORE_B }), items, {
      ...opts,
      pickupLocation: "Mumbai Warehouse",
    });
    expect(a.pickup_location).toBe("Ahmedabad Warehouse");
    expect(b.pickup_location).toBe("Mumbai Warehouse");
  });
});

/* ------------------------- Authentication + client ------------------------ */

const TOKEN_A = "token-for-store-a";
const TOKEN_B = "token-for-store-b";

const CREATE_OK = {
  order_id: 78330173,
  channel_order_id: "EE-1001-42",
  shipment_id: 77784302,
  status: "NEW",
  status_code: 1,
  onboarding_completed_now: 0,
  awb_code: "",
  courier_company_id: null,
  courier_name: "",
};

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Fresh module instance per test so the per-store token cache starts empty. */
async function loadClient() {
  vi.resetModules();
  return import("./shiprocket");
}

type Call = [string, RequestInit];

const url = (c: Call) => String(c[0]);
const auth = (c: Call) => (c[1].headers as Record<string, string>)?.Authorization;
const bodyOf = (c: Call) => JSON.parse(String(c[1].body)) as Record<string, unknown>;
const isLogin = (c: Call) => url(c).endsWith("/auth/login");

let fetchMock: ReturnType<typeof vi.fn>;

/**
 * Answers login calls with a token chosen by the email in the request, so a
 * test can prove which account a given request authenticated as.
 */
function routeByAccount() {
  fetchMock.mockImplementation((input: string, init: RequestInit) => {
    if (String(input).endsWith("/auth/login")) {
      const { email } = JSON.parse(String(init.body)) as { email: string };
      const token = email === ACCOUNT_A.email ? TOKEN_A : TOKEN_B;
      return Promise.resolve(reply(200, { token }));
    }
    return Promise.resolve(reply(200, CREATE_OK));
  });
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("multi-store Shiprocket accounts", () => {
  it("authenticates each store against its own Shiprocket account", async () => {
    const { createShiprocketClient } = await loadClient();
    routeByAccount();

    await createShiprocketClient(ACCOUNT_A).createOrder(
      buildShiprocketOrderPayload(order({ storeId: STORE_A }), items, opts),
    );
    await createShiprocketClient(ACCOUNT_B).createOrder(
      buildShiprocketOrderPayload(order({ storeId: STORE_B }), items, opts),
    );

    const logins = (fetchMock.mock.calls as Call[]).filter(isLogin).map(bodyOf);
    expect(logins).toEqual([
      { email: ACCOUNT_A.email, password: ACCOUNT_A.password },
      { email: ACCOUNT_B.email, password: ACCOUNT_B.password },
    ]);
  });

  it("never lets store A's request carry store B's token", async () => {
    const { createShiprocketClient } = await loadClient();
    routeByAccount();

    await createShiprocketClient(ACCOUNT_A).createOrder(
      buildShiprocketOrderPayload(order({ storeId: STORE_A }), items, opts),
    );
    await createShiprocketClient(ACCOUNT_B).createOrder(
      buildShiprocketOrderPayload(order({ storeId: STORE_B }), items, opts),
    );

    const creates = (fetchMock.mock.calls as Call[]).filter((c) => !isLogin(c));
    expect(auth(creates[0])).toBe(`Bearer ${TOKEN_A}`);
    expect(auth(creates[1])).toBe(`Bearer ${TOKEN_B}`);
  });

  it("caches a token per store — store B's login does not serve store A", async () => {
    const { createShiprocketClient, hasCachedToken } = await loadClient();
    routeByAccount();

    const clientB = createShiprocketClient(ACCOUNT_B);
    await clientB.verify();

    expect(hasCachedToken(STORE_B)).toBe(true);
    // Store A has never logged in, so it must still be cold.
    expect(hasCachedToken(STORE_A)).toBe(false);

    await createShiprocketClient(ACCOUNT_A).verify();
    const logins = (fetchMock.mock.calls as Call[]).filter(isLogin);
    expect(logins).toHaveLength(2);
  });

  it("reuses each store's cached token across later calls", async () => {
    const { createShiprocketClient } = await loadClient();
    routeByAccount();

    const clientA = createShiprocketClient(ACCOUNT_A);
    const payload = buildShiprocketOrderPayload(order(), items, opts);
    await clientA.createOrder(payload);
    await clientA.createOrder(payload);
    await clientA.createOrder(payload);

    const logins = (fetchMock.mock.calls as Call[]).filter(isLogin);
    expect(logins).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("sends each store's own pickup location", async () => {
    const { createShiprocketClient } = await loadClient();
    routeByAccount();

    const clientA = createShiprocketClient(ACCOUNT_A);
    const clientB = createShiprocketClient(ACCOUNT_B);
    await clientA.createOrder(
      buildShiprocketOrderPayload(order({ storeId: STORE_A }), items, {
        ...opts,
        pickupLocation: clientA.pickupLocation,
      }),
    );
    await clientB.createOrder(
      buildShiprocketOrderPayload(order({ storeId: STORE_B }), items, {
        ...opts,
        pickupLocation: clientB.pickupLocation,
      }),
    );

    const creates = (fetchMock.mock.calls as Call[]).filter((c) => !isLogin(c));
    expect(bodyOf(creates[0]).pickup_location).toBe("Ahmedabad Warehouse");
    expect(bodyOf(creates[1]).pickup_location).toBe("Mumbai Warehouse");
  });

  it("re-authenticates only the store that got a 401", async () => {
    const { createShiprocketClient } = await loadClient();
    routeByAccount();

    // Warm both stores.
    await createShiprocketClient(ACCOUNT_A).verify();
    await createShiprocketClient(ACCOUNT_B).verify();
    fetchMock.mockClear();

    // Store A's token is now stale; store B's is untouched.
    let seenStaleOnce = false;
    fetchMock.mockImplementation((input: string, init: RequestInit) => {
      if (String(input).endsWith("/auth/login")) {
        const { email } = JSON.parse(String(init.body)) as { email: string };
        return Promise.resolve(reply(200, { token: email === ACCOUNT_A.email ? "fresh-a" : TOKEN_B }));
      }
      if (!seenStaleOnce && (init.headers as Record<string, string>).Authorization === `Bearer ${TOKEN_A}`) {
        seenStaleOnce = true;
        return Promise.resolve(reply(401, { message: "Unauthorized" }));
      }
      return Promise.resolve(reply(200, CREATE_OK));
    });

    await createShiprocketClient(ACCOUNT_A).createOrder(
      buildShiprocketOrderPayload(order({ storeId: STORE_A }), items, opts),
    );
    await createShiprocketClient(ACCOUNT_B).createOrder(
      buildShiprocketOrderPayload(order({ storeId: STORE_B }), items, opts),
    );

    const logins = (fetchMock.mock.calls as Call[]).filter(isLogin).map(bodyOf);
    // Exactly one re-login, and it was store A's.
    expect(logins).toEqual([{ email: ACCOUNT_A.email, password: ACCOUNT_A.password }]);

    const creates = (fetchMock.mock.calls as Call[]).filter((c) => !isLogin(c));
    expect(auth(creates[creates.length - 2])).toBe("Bearer fresh-a");
    // Store B still rides its original token.
    expect(auth(creates[creates.length - 1])).toBe(`Bearer ${TOKEN_B}`);
  });

  it("stops reusing a token once the store's credentials change", async () => {
    const { createShiprocketClient } = await loadClient();
    let issued = 0;
    fetchMock.mockImplementation((input: string) => {
      if (String(input).endsWith("/auth/login")) {
        issued += 1;
        return Promise.resolve(reply(200, { token: `token-${issued}` }));
      }
      return Promise.resolve(reply(200, CREATE_OK));
    });

    await createShiprocketClient(ACCOUNT_A).verify();
    // Same store id, new password — the cached token must not be reused.
    await createShiprocketClient({ ...ACCOUNT_A, password: "rotated-password" }).verify();

    expect((fetchMock.mock.calls as Call[]).filter(isLogin)).toHaveLength(2);
  });

  it("concurrent calls for one store trigger a single login", async () => {
    const { createShiprocketClient } = await loadClient();
    routeByAccount();

    const client = createShiprocketClient(ACCOUNT_A);
    const payload = buildShiprocketOrderPayload(order(), items, opts);
    await Promise.all([
      client.createOrder(payload),
      client.createOrder(payload),
      client.createOrder(payload),
    ]);

    expect((fetchMock.mock.calls as Call[]).filter(isLogin)).toHaveLength(1);
  });

  it("concurrent calls for two stores trigger one login each", async () => {
    const { createShiprocketClient } = await loadClient();
    routeByAccount();

    const payload = buildShiprocketOrderPayload(order(), items, opts);
    await Promise.all([
      createShiprocketClient(ACCOUNT_A).createOrder(payload),
      createShiprocketClient(ACCOUNT_B).createOrder(payload),
      createShiprocketClient(ACCOUNT_A).createOrder(payload),
      createShiprocketClient(ACCOUNT_B).createOrder(payload),
    ]);

    const logins = (fetchMock.mock.calls as Call[]).filter(isLogin).map((c) => bodyOf(c).email);
    expect(logins).toHaveLength(2);
    expect(new Set(logins)).toEqual(new Set([ACCOUNT_A.email, ACCOUNT_B.email]));
  });

  it("resetting one store's token leaves the other store's alone", async () => {
    const { createShiprocketClient, resetShiprocketAuth, hasCachedToken } = await loadClient();
    routeByAccount();

    await createShiprocketClient(ACCOUNT_A).verify();
    await createShiprocketClient(ACCOUNT_B).verify();

    resetShiprocketAuth(STORE_A);
    expect(hasCachedToken(STORE_A)).toBe(false);
    expect(hasCachedToken(STORE_B)).toBe(true);
  });
});

describe("shiprocket configuration errors", () => {
  it("refuses to build a client with no credentials", async () => {
    const { createShiprocketClient, ShiprocketError } = await loadClient();
    const build = () => createShiprocketClient({ ...ACCOUNT_A, email: "", password: "" });

    expect(build).toThrow(ShiprocketError);
    try {
      build();
    } catch (e) {
      expect((e as SrError).code).toBe("not_configured");
      expect((e as Error).message).toMatch(/no Shiprocket credentials/i);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses to build a client with no pickup location", async () => {
    const { createShiprocketClient, ShiprocketError } = await loadClient();
    const build = () => createShiprocketClient({ ...ACCOUNT_A, pickupLocation: "" });

    expect(build).toThrow(ShiprocketError);
    try {
      build();
    } catch (e) {
      expect((e as SrError).code).toBe("not_configured");
      expect((e as Error).message).toMatch(/pickup location/i);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports invalid credentials clearly", async () => {
    const { createShiprocketClient, ShiprocketError } = await loadClient();
    fetchMock.mockResolvedValue(reply(403, { message: "Invalid email or password" }));

    const err = await createShiprocketClient(ACCOUNT_A).verify().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ShiprocketError);
    expect((err as SrError).code).toBe("invalid_credentials");
  });

  it("never puts a password or a token in an error message", async () => {
    const { createShiprocketClient } = await loadClient();
    fetchMock.mockResolvedValue(reply(403, { message: "Invalid email or password" }));

    const err = (await createShiprocketClient(ACCOUNT_A)
      .verify()
      .catch((e: unknown) => e)) as Error;

    expect(err.message).not.toContain(ACCOUNT_A.password);
    expect(err.message).not.toContain(TOKEN_A);
  });
});

/* ---------------------------- Pickup addresses ---------------------------- */

describe("reading an account's pickup addresses", () => {
  const CREDENTIALS_A = {
    storeId: STORE_A,
    email: ACCOUNT_A.email,
    password: ACCOUNT_A.password,
  };

  /** Login, then whatever the pickup endpoint should answer with. */
  function routePickup(body: unknown, status = 200) {
    fetchMock.mockImplementation((input: string) =>
      Promise.resolve(
        String(input).endsWith("/auth/login")
          ? reply(200, { token: TOKEN_A })
          : reply(status, body),
      ),
    );
  }

  const ROW = {
    pickup_location: "Ahmedabad Warehouse",
    address: "12 GIDC Road",
    city: "Ahmedabad",
    state: "Gujarat",
    pin_code: "380015",
    is_primary_location: 1,
  };

  it("connecting needs only an email and a password — no pickup details", async () => {
    const { createShiprocketAuthClient } = await loadClient();
    routePickup({ data: { shipping_address: [ROW] } });

    const client = createShiprocketAuthClient(CREDENTIALS_A);
    await client.verify();
    const addresses = await client.listPickupAddresses();

    expect(addresses).toEqual([
      {
        nickname: "Ahmedabad Warehouse",
        pincode: "380015",
        address: "12 GIDC Road",
        city: "Ahmedabad",
        state: "Gujarat",
        primary: true,
      },
    ]);
    // Read-only: a login and a GET, nothing that books anything.
    const calls = fetchMock.mock.calls as Call[];
    expect(calls.map(url)).toEqual([
      expect.stringMatching(/\/auth\/login$/),
      expect.stringContaining("/settings/company/pickup"),
    ]);
    expect(calls[1][1].method).toBe("GET");
    expect(auth(calls[1])).toBe(`Bearer ${TOKEN_A}`);
  });

  it("accepts the other payload shape Shiprocket returns for some accounts", async () => {
    const { createShiprocketAuthClient } = await loadClient();
    routePickup({ data: { data: [ROW] } });

    const addresses = await createShiprocketAuthClient(CREDENTIALS_A).listPickupAddresses();
    expect(addresses.map((a) => a.nickname)).toEqual(["Ahmedabad Warehouse"]);
  });

  it("drops rows with no nickname, and lists one address once", async () => {
    const { createShiprocketAuthClient } = await loadClient();
    routePickup({
      data: {
        shipping_address: [
          ROW,
          // A nickname is the only part the order API can use.
          { address: "Unnamed depot", pin_code: "560001" },
          ROW,
        ],
      },
    });

    const addresses = await createShiprocketAuthClient(CREDENTIALS_A).listPickupAddresses();
    expect(addresses.map((a) => a.nickname)).toEqual(["Ahmedabad Warehouse"]);
  });

  it("an account with no addresses is an empty list, not an error", async () => {
    const { createShiprocketAuthClient } = await loadClient();
    routePickup({ data: { shipping_address: [] } });

    await expect(
      createShiprocketAuthClient(CREDENTIALS_A).listPickupAddresses(),
    ).resolves.toEqual([]);
  });

  it("picks the primary address, else the only one, else nothing to pick", async () => {
    const { choosePickupAddress } = await loadClient();
    const ahmedabad = { nickname: "Ahmedabad", pincode: "380015", address: null, city: null, state: null, primary: false };
    const mumbai = { nickname: "Mumbai", pincode: "400001", address: null, city: null, state: null, primary: true };

    expect(choosePickupAddress([ahmedabad, mumbai])?.nickname).toBe("Mumbai");
    expect(choosePickupAddress([ahmedabad])?.nickname).toBe("Ahmedabad");
    expect(choosePickupAddress([])).toBeNull();
  });

  it("keeps the address a store already ships from, matched case-insensitively", async () => {
    const { choosePickupAddress } = await loadClient();
    const ahmedabad = { nickname: "Ahmedabad", pincode: "380015", address: null, city: null, state: null, primary: false };
    const mumbai = { nickname: "Mumbai", pincode: "400001", address: null, city: null, state: null, primary: true };

    expect(choosePickupAddress([ahmedabad, mumbai], "ahmedabad")?.nickname).toBe("Ahmedabad");
    // Gone from the account — fall back to the primary rather than keep a
    // nickname Shiprocket would reject.
    expect(choosePickupAddress([ahmedabad, mumbai], "Closed Depot")?.nickname).toBe("Mumbai");
  });
});

describe("shiprocket create order", () => {
  it("posts to orders/create/adhoc and returns the real ids", async () => {
    const { createShiprocketClient } = await loadClient();
    routeByAccount();

    const res = await createShiprocketClient(ACCOUNT_A).createOrder(
      buildShiprocketOrderPayload(order(), items, opts),
    );

    const creates = (fetchMock.mock.calls as Call[]).filter((c) => !isLogin(c));
    expect(url(creates[0])).toBe("https://apiv2.shiprocket.in/v1/external/orders/create/adhoc");
    expect(res.shiprocketOrderId).toBe("78330173");
    expect(res.shiprocketShipmentId).toBe("77784302");
  });

  it("keeps awb and courier null when Shiprocket returns them empty", async () => {
    const { createShiprocketClient } = await loadClient();
    routeByAccount();

    const res = await createShiprocketClient(ACCOUNT_A).createOrder(
      buildShiprocketOrderPayload(order(), items, opts),
    );
    expect(res.awb).toBeNull();
    expect(res.courier).toBeNull();
  });

  it("flags a duplicate order_id distinctly from other validation errors", async () => {
    const { createShiprocketClient } = await loadClient();
    fetchMock.mockResolvedValueOnce(reply(200, { token: TOKEN_A })).mockResolvedValueOnce(
      reply(422, {
        message: "The given data was invalid.",
        errors: { order_id: ["The order id has already been taken."] },
      }),
    );

    const err = await createShiprocketClient(ACCOUNT_A)
      .createOrder(buildShiprocketOrderPayload(order(), items, opts))
      .catch((e: unknown) => e);

    expect((err as SrError).code).toBe("duplicate");
    expect((err as Error).message).toContain("already been taken");
  });

  it("surfaces a wrong pickup location as an actionable message", async () => {
    const { createShiprocketClient } = await loadClient();
    fetchMock
      .mockResolvedValueOnce(reply(200, { token: TOKEN_A }))
      .mockResolvedValueOnce(reply(422, { message: "Wrong Pickup location entered" }));

    const err = await createShiprocketClient(ACCOUNT_A)
      .createOrder(buildShiprocketOrderPayload(order(), items, opts))
      .catch((e: unknown) => e);

    expect((err as SrError).code).toBe("invalid_request");
    expect((err as Error).message).toContain("Wrong Pickup location");
  });

  it("treats a missing shipment id as malformed rather than inventing one", async () => {
    const { createShiprocketClient } = await loadClient();
    fetchMock
      .mockResolvedValueOnce(reply(200, { token: TOKEN_A }))
      .mockResolvedValueOnce(reply(200, { order_id: 1, status: "NEW" }));

    const err = await createShiprocketClient(ACCOUNT_A)
      .createOrder(buildShiprocketOrderPayload(order(), items, opts))
      .catch((e: unknown) => e);

    expect((err as SrError).code).toBe("malformed");
  });

  it("reports a timeout without claiming the order was not created", async () => {
    const { createShiprocketClient } = await loadClient();
    const timeout = Object.assign(new Error("timed out"), { name: "TimeoutError" });
    fetchMock.mockResolvedValueOnce(reply(200, { token: TOKEN_A })).mockRejectedValueOnce(timeout);

    const err = await createShiprocketClient(ACCOUNT_A)
      .createOrder(buildShiprocketOrderPayload(order(), items, opts))
      .catch((e: unknown) => e);

    expect((err as SrError).code).toBe("network");
    expect((err as Error).message).toMatch(/check the Shiprocket panel/i);
  });
});

/* ---------------------- Phase 3 — serviceability + AWB -------------------- */

const SERVICEABILITY_OK = {
  status: 200,
  data: {
    recommended_courier_company_id: 51,
    available_courier_companies: [
      {
        courier_company_id: 51,
        courier_name: "Delhivery Surface",
        rate: 78.5,
        etd: "Aug 27, 2026",
        estimated_delivery_days: "3",
      },
      {
        courier_company_id: 12,
        courier_name: "Bluedart Air",
        rate: 142,
        etd: "Aug 25, 2026",
        estimated_delivery_days: "1",
      },
      // No id — cannot be booked, so it must not be offered as an option.
      { courier_name: "Ghost Courier", rate: 10 },
    ],
  },
};

const ASSIGN_OK = {
  awb_assign_status: 1,
  response: {
    data: {
      awb_code: "1091116116564",
      courier_company_id: 51,
      courier_name: "Delhivery Surface",
      shipment_id: 77784302,
      order_id: 78330173,
      applied_weight: 0.5,
    },
  },
};

/** Login answered per account; every other call answered with `body`. */
function routeWith(body: unknown) {
  fetchMock.mockImplementation((input: string, init: RequestInit) => {
    if (String(input).includes("/auth/login")) {
      const { email } = JSON.parse(String(init.body)) as { email: string };
      return Promise.resolve(reply(200, { token: email === ACCOUNT_A.email ? TOKEN_A : TOKEN_B }));
    }
    return Promise.resolve(reply(200, body));
  });
}

const QUOTE = { deliveryPostcode: "560025", cod: false, weight: 0.5 };

describe("courier serviceability", () => {
  it("GETs the documented endpoint with this store's pickup pincode", async () => {
    const { createShiprocketClient } = await loadClient();
    routeWith(SERVICEABILITY_OK);

    await createShiprocketClient(ACCOUNT_A).serviceability(QUOTE);

    const call = (fetchMock.mock.calls as Call[]).find((c) => !isLogin(c))!;
    const u = new URL(url(call));
    expect(u.pathname).toBe("/v1/external/courier/serviceability/");
    expect(u.searchParams.get("pickup_postcode")).toBe("380015");
    expect(u.searchParams.get("delivery_postcode")).toBe("560025");
    expect(u.searchParams.get("cod")).toBe("0");
    expect(u.searchParams.get("weight")).toBe("0.5");
    expect(call[1].method).toBe("GET");
  });

  it("each store quotes from its own pickup pincode", async () => {
    const { createShiprocketClient } = await loadClient();
    routeWith(SERVICEABILITY_OK);

    await createShiprocketClient(ACCOUNT_A).serviceability(QUOTE);
    await createShiprocketClient(ACCOUNT_B).serviceability(QUOTE);

    const quotes = (fetchMock.mock.calls as Call[]).filter((c) => !isLogin(c));
    expect(new URL(url(quotes[0])).searchParams.get("pickup_postcode")).toBe("380015");
    expect(new URL(url(quotes[1])).searchParams.get("pickup_postcode")).toBe("400001");
  });

  it("flags the courier Shiprocket recommends", async () => {
    const { createShiprocketClient } = await loadClient();
    routeWith(SERVICEABILITY_OK);

    const res = await createShiprocketClient(ACCOUNT_A).serviceability(QUOTE);

    expect(res.recommendedCourierId).toBe("51");
    expect(res.couriers.find((c) => c.courierId === "51")?.recommended).toBe(true);
    expect(res.couriers.find((c) => c.courierId === "12")?.recommended).toBe(false);
  });

  it("drops quotes with no courier id — they could not be booked", async () => {
    const { createShiprocketClient } = await loadClient();
    routeWith(SERVICEABILITY_OK);

    const res = await createShiprocketClient(ACCOUNT_A).serviceability(QUOTE);

    expect(res.couriers).toHaveLength(2);
    expect(res.couriers.map((c) => c.courierName)).not.toContain("Ghost Courier");
    expect(res.couriers[0]).toMatchObject({
      courierId: "51",
      courierName: "Delhivery Surface",
      rate: 78.5,
      estimatedDeliveryDays: "3",
    });
  });

  it("marks COD as 1 for a cash-on-delivery order", async () => {
    const { createShiprocketClient } = await loadClient();
    routeWith(SERVICEABILITY_OK);

    await createShiprocketClient(ACCOUNT_A).serviceability({ ...QUOTE, cod: true });

    const call = (fetchMock.mock.calls as Call[]).find((c) => !isLogin(c))!;
    expect(new URL(url(call)).searchParams.get("cod")).toBe("1");
  });

  it("refuses without a pickup pincode instead of guessing one", async () => {
    const { createShiprocketClient } = await loadClient();

    const err = await createShiprocketClient({ ...ACCOUNT_A, pickupPincode: null })
      .serviceability(QUOTE)
      .catch((e: unknown) => e);

    expect((err as SrError).code).toBe("not_configured");
    expect((err as Error).message).toMatch(/pickup pincode/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("AWB assignment", () => {
  it("POSTs shipment_id and returns the real AWB and courier", async () => {
    const { createShiprocketClient } = await loadClient();
    routeWith(ASSIGN_OK);

    const res = await createShiprocketClient(ACCOUNT_A).assignAwb("77784302");

    const call = (fetchMock.mock.calls as Call[]).find((c) => !isLogin(c))!;
    expect(url(call)).toBe("https://apiv2.shiprocket.in/v1/external/courier/assign/awb");
    expect(bodyOf(call)).toEqual({ shipment_id: "77784302" });
    expect(res).toEqual({
      awb: "1091116116564",
      courierId: "51",
      courierName: "Delhivery Surface",
    });
  });

  it("omits courier_id so Shiprocket picks, and sends it when one is chosen", async () => {
    const { createShiprocketClient } = await loadClient();
    routeWith(ASSIGN_OK);

    await createShiprocketClient(ACCOUNT_A).assignAwb("77784302");
    await createShiprocketClient(ACCOUNT_A).assignAwb("77784303", "12");

    const calls = (fetchMock.mock.calls as Call[]).filter((c) => !isLogin(c));
    expect(bodyOf(calls[0])).toEqual({ shipment_id: "77784302" });
    expect(bodyOf(calls[1])).toEqual({ shipment_id: "77784303", courier_id: "12" });
  });

  it("treats HTTP 200 with no AWB as a failure, never inventing one", async () => {
    const { createShiprocketClient } = await loadClient();
    // Shiprocket reports "could not assign" as a 200 with awb_assign_status 0.
    routeWith({ awb_assign_status: 0, message: "Courier not available for this pincode" });

    const err = await createShiprocketClient(ACCOUNT_A)
      .assignAwb("77784302")
      .catch((e: unknown) => e);

    expect((err as SrError).code).toBe("invalid_request");
    expect((err as Error).message).toContain("Courier not available");
  });

  it("explains an empty response rather than returning a blank AWB", async () => {
    const { createShiprocketClient } = await loadClient();
    routeWith({ awb_assign_status: 0, response: { data: { awb_code: "" } } });

    const err = await createShiprocketClient(ACCOUNT_A)
      .assignAwb("77784302")
      .catch((e: unknown) => e);

    expect((err as SrError).code).toBe("invalid_request");
    expect((err as Error).message).toMatch(/serviceability|balance/i);
  });

  it("uses the calling store's own token", async () => {
    const { createShiprocketClient } = await loadClient();
    routeWith(ASSIGN_OK);

    await createShiprocketClient(ACCOUNT_B).assignAwb("77784302");

    const call = (fetchMock.mock.calls as Call[]).find((c) => !isLogin(c))!;
    expect(auth(call)).toBe(`Bearer ${TOKEN_B}`);
  });
});

/* ------------------ Pickup, documents and tracking endpoints -------------- */

const firstApiCall = () => (fetchMock.mock.calls as Call[]).find((c) => !isLogin(c))!;

describe("pickup", () => {
  it("POSTs an array of shipment ids to generate/pickup", async () => {
    const { createShiprocketClient } = await loadClient();
    routeWith({
      pickup_status: 1,
      response: { pickup_scheduled_date: "2026-08-25 14:00", pickup_token_number: "Ref 5512" },
    });

    const res = await createShiprocketClient(ACCOUNT_A).generatePickup(["77784302"]);

    expect(url(firstApiCall())).toBe(
      "https://apiv2.shiprocket.in/v1/external/courier/generate/pickup",
    );
    expect(bodyOf(firstApiCall())).toEqual({ shipment_id: ["77784302"] });
    expect(res).toEqual({
      scheduledDate: "2026-08-25 14:00",
      tokenNumber: "Ref 5512",
      alreadyScheduled: false,
    });
  });

  it("reports an existing booking as success rather than an error", async () => {
    const { createShiprocketClient } = await loadClient();
    fetchMock
      .mockResolvedValueOnce(reply(200, { token: TOKEN_A }))
      .mockResolvedValueOnce(reply(422, { message: "Already in pickup queue" }));

    const res = await createShiprocketClient(ACCOUNT_A).generatePickup(["77784302"]);
    expect(res.alreadyScheduled).toBe(true);
  });

  it("still surfaces a genuine pickup failure", async () => {
    const { createShiprocketClient } = await loadClient();
    fetchMock
      .mockResolvedValueOnce(reply(200, { token: TOKEN_A }))
      .mockResolvedValueOnce(reply(422, { message: "Pickup address is not verified" }));

    const err = await createShiprocketClient(ACCOUNT_A)
      .generatePickup(["77784302"])
      .catch((e: unknown) => e);

    expect((err as SrError).code).toBe("invalid_request");
    expect((err as Error).message).toContain("not verified");
  });
});

describe("manifest, label and invoice", () => {
  it("generates a manifest from shipment ids", async () => {
    const { createShiprocketClient } = await loadClient();
    routeWith({ status: 1, manifest_url: "https://sr.test/m.pdf" });

    const res = await createShiprocketClient(ACCOUNT_A).generateManifest(["77784302", "77784303"]);

    expect(url(firstApiCall())).toBe("https://apiv2.shiprocket.in/v1/external/manifests/generate");
    expect(bodyOf(firstApiCall())).toEqual({ shipment_id: ["77784302", "77784303"] });
    expect(res).toBe("https://sr.test/m.pdf");
  });

  it("generates a label from shipment ids", async () => {
    const { createShiprocketClient } = await loadClient();
    routeWith({ label_created: 1, label_url: "https://sr.test/l.pdf" });

    const res = await createShiprocketClient(ACCOUNT_A).generateLabel(["77784302"]);

    expect(url(firstApiCall())).toBe(
      "https://apiv2.shiprocket.in/v1/external/courier/generate/label",
    );
    expect(bodyOf(firstApiCall())).toEqual({ shipment_id: ["77784302"] });
    expect(res).toBe("https://sr.test/l.pdf");
  });

  it("generates an invoice from order ids, not shipment ids", async () => {
    const { createShiprocketClient } = await loadClient();
    routeWith({ is_invoice_created: true, invoice_url: "https://sr.test/i.pdf" });

    const res = await createShiprocketClient(ACCOUNT_A).printInvoice(["78330173"]);

    expect(url(firstApiCall())).toBe("https://apiv2.shiprocket.in/v1/external/orders/print/invoice");
    expect(bodyOf(firstApiCall())).toEqual({ ids: ["78330173"] });
    expect(res).toBe("https://sr.test/i.pdf");
  });

  it("treats a missing document URL as a failure, not an empty link", async () => {
    const { createShiprocketClient } = await loadClient();
    routeWith({ label_created: 0, label_url: "" });

    const err = await createShiprocketClient(ACCOUNT_A)
      .generateLabel(["77784302"])
      .catch((e: unknown) => e);

    expect((err as SrError).code).toBe("invalid_request");
    expect((err as Error).message).toMatch(/AWB must be assigned/i);
  });
});

describe("tracking", () => {
  const TRACK_OK = {
    tracking_data: {
      shipment_track: [
        { current_status: "Out For Delivery", courier_name: "Delhivery", edd: "2026-08-27" },
      ],
      shipment_track_activities: [
        { date: "2026-08-24 10:00", status: "PKD", activity: "Picked up", location: "Ahmedabad" },
      ],
      track_url: "https://sr.test/t/1091116116564",
    },
  };

  it("GETs the AWB endpoint and flattens the payload", async () => {
    const { createShiprocketClient } = await loadClient();
    routeWith(TRACK_OK);

    const res = await createShiprocketClient(ACCOUNT_A).trackByAwb("1091116116564");

    expect(url(firstApiCall())).toBe(
      "https://apiv2.shiprocket.in/v1/external/courier/track/awb/1091116116564",
    );
    expect(firstApiCall()[1].method).toBe("GET");
    expect(res.currentStatus).toBe("Out For Delivery");
    expect(res.expectedDelivery).toBe("2026-08-27");
    expect(res.trackUrl).toBe("https://sr.test/t/1091116116564");
    expect(res.activities).toEqual([
      { date: "2026-08-24 10:00", status: "PKD", activity: "Picked up", location: "Ahmedabad" },
    ]);
  });

  it("returns empty rather than throwing for an unscanned AWB", async () => {
    const { createShiprocketClient } = await loadClient();
    routeWith({ tracking_data: { track_status: 0, shipment_track: [] } });

    const res = await createShiprocketClient(ACCOUNT_A).trackByAwb("1091116116564");

    expect(res.currentStatus).toBeNull();
    expect(res.activities).toEqual([]);
  });

  it("escapes the AWB into the path", async () => {
    const { createShiprocketClient } = await loadClient();
    routeWith(TRACK_OK);

    await createShiprocketClient(ACCOUNT_A).trackByAwb("AB/12 34");
    expect(url(firstApiCall())).toContain("/track/awb/AB%2F12%2034");
  });
});

describe("courier status mapping", () => {
  it("maps the statuses the CRM models", async () => {
    const { mapShipmentStatus } = await loadClient();
    expect(mapShipmentStatus("Delivered")).toBe("delivered");
    expect(mapShipmentStatus("IN TRANSIT")).toBe("in_transit");
    expect(mapShipmentStatus("Picked Up")).toBe("in_transit");
    expect(mapShipmentStatus("Pickup Scheduled")).toBe("pickup_scheduled");
  });

  it("prefers 'out for delivery' over the 'delivery' substring", async () => {
    const { mapShipmentStatus } = await loadClient();
    expect(mapShipmentStatus("Out For Delivery")).toBe("out_for_delivery");
  });

  it("returns null for anything it cannot place, rather than guessing", async () => {
    const { mapShipmentStatus } = await loadClient();
    expect(mapShipmentStatus("RTO Initiated")).toBeNull();
    expect(mapShipmentStatus("Something New")).toBeNull();
    expect(mapShipmentStatus(null)).toBeNull();
  });
});
