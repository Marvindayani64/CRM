import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Store-level configuration: the Shopify Admin API token on an existing store,
 * and the per-store Shiprocket account.
 *
 * Both credentials are proven against the live API before anything is written,
 * both are stored encrypted, and neither ever comes back out — the assertions
 * below pin all three properties, plus the rule that keeps them independent:
 * saving Shopify settings must not disturb the Shiprocket account, and one
 * store's credentials must never be reachable from another store.
 *
 * The database and the network are mocked. No Mongo connection is opened, no
 * Shopify or Shiprocket request is made.
 */

/* --------------------------------- Mocks ---------------------------------- */

const h = vi.hoisted(() => {
  type Doc = Record<string, unknown>;
  function chain<T>(value: T): { select: () => unknown; lean: () => Promise<T> } {
    return { select: () => chain(value), lean: async () => value };
  }
  return {
    chain,
    stores: new Map<number, Doc>(),
    integrations: new Map<number, Doc>(),
    storesUpdateOne: vi.fn(),
    integrationUpsert: vi.fn(),
    integrationUpdateOne: vi.fn(),
    integrationDelete: vi.fn(),
    logActivity: vi.fn(),
    verifyShopConnection: vi.fn(),
    syncStoreOrders: vi.fn(),
  };
});

vi.mock("../queries/connection", () => ({}));

vi.mock("@db/models", () => ({
  // `toApi` only renames `_id` → `id`; the fixtures below carry both.
  toApi: <T,>(v: T): T => v,
  Orders: { aggregate: async () => [] },
  Stores: {
    find: () => ({ sort: () => h.chain([...h.stores.values()]) }),
    findById: (id: number) => h.chain(h.stores.get(id) ?? null),
    findOne: (filter: { domain?: string }) =>
      h.chain([...h.stores.values()].find((s) => s.domain === filter.domain) ?? null),
    updateOne: (...a: unknown[]) => h.storesUpdateOne(...a),
    create: async (doc: Record<string, unknown>) => ({ ...doc, _id: 99 }),
  },
  ShiprocketIntegrations: {
    findOne: (filter: { storeId: number }) => h.chain(h.integrations.get(filter.storeId) ?? null),
    findOneAndUpdate: (...a: unknown[]) => h.integrationUpsert(...a),
    updateOne: (...a: unknown[]) => h.integrationUpdateOne(...a),
    deleteOne: (...a: unknown[]) => h.integrationDelete(...a),
  },
}));

vi.mock("../helpers", () => ({ logActivity: (...a: unknown[]) => h.logActivity(...a) }));

// Only the round trip is stubbed — masking is the real implementation, since
// what it produces is exactly what reaches the browser.
vi.mock("../lib/crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/crypto")>();
  return {
    ...actual,
    encryptSecret: (v: string) => `enc:${v}`,
    decryptSecret: (v: string) => v.replace(/^enc:/, ""),
  };
});

// The Shopify *client* is stubbed; domain parsing and the error type are real.
vi.mock("../lib/shopify", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/shopify")>();
  return { ...actual, verifyShopConnection: (...a: unknown[]) => h.verifyShopConnection(...a) };
});

vi.mock("../queries/shopifySync", () => ({
  syncStoreOrders: (...a: unknown[]) => h.syncStoreOrders(...a),
}));

import { createCallerFactory, router } from "../auth";
import { ShopifyError } from "../lib/shopify";
import { resetShiprocketAuth } from "../lib/shiprocket";
import { shiprocketRouter } from "./shiprocketRouter";
import { storeRouter } from "./storeRouter";

/* -------------------------------- Fixtures -------------------------------- */

const STORE_A = 1;
const STORE_B = 2;
/** A store whose token was never saved (or was cleared by a failed migration). */
const STORE_NO_TOKEN = 3;

function storeDoc(id: number, name: string, overrides: Record<string, unknown> = {}) {
  return {
    _id: id,
    id,
    name,
    domain: `${name.toLowerCase().replace(/\s+/g, "-")}.myshopify.com`,
    shopName: name,
    apiKeyMasked: `shpat_••••${String(id).repeat(4)}`,
    accessTokenEnc: `enc:shpat_token_for_store_${id}`,
    logoColor: "#0ea5e9",
    status: "connected",
    lastSyncAt: null,
    lastSyncedAt: null,
    lastSyncError: null,
    ...overrides,
  };
}

function integrationDoc(storeId: number, email: string, pickup: string) {
  return {
    _id: 100 + storeId,
    id: 100 + storeId,
    storeId,
    email,
    emailMasked: `${email.slice(0, 2)}••••${email.slice(email.lastIndexOf("@"))}`,
    passwordEnc: `enc:password-for-store-${storeId}`,
    pickupLocation: pickup,
    pickupPincode: "380015",
    status: "active",
    lastVerifiedAt: null,
    lastError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

const admin = { id: 1, name: "Aarav Shah", role: "admin" };
const caller = createCallerFactory(router({ stores: storeRouter, shiprocket: shiprocketRouter }))(
  { user: admin } as never,
);

const NEW_TOKEN = "shpat_a1b2c3d4e5f6a7b8c9d0";

let fetchMock: ReturnType<typeof vi.fn>;
/** What `GET /settings/company/pickup` returns for the account being tested. */
let pickupRows: Array<Record<string, unknown>>;

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** The `$set` of the single `Stores.updateOne` call. */
function storeSet(): Record<string, unknown> {
  expect(h.storesUpdateOne).toHaveBeenCalledTimes(1);
  return (h.storesUpdateOne.mock.calls[0][1] as { $set: Record<string, unknown> }).$set;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetShiprocketAuth();

  h.stores.clear();
  h.stores.set(STORE_A, storeDoc(STORE_A, "ThePlanetSoft"));
  h.stores.set(STORE_B, storeDoc(STORE_B, "Ethnic Elegance"));
  h.stores.set(
    STORE_NO_TOKEN,
    storeDoc(STORE_NO_TOKEN, "Unlinked Store", {
      accessTokenEnc: null,
      apiKeyMasked: null,
      status: "error",
    }),
  );

  h.integrations.clear();

  h.storesUpdateOne.mockResolvedValue({});
  h.integrationUpdateOne.mockResolvedValue({});
  h.integrationDelete.mockResolvedValue({});
  // Make the upsert actually write, so what the router returns afterwards is
  // built from what was stored.
  h.integrationUpsert.mockImplementation(
    async (filter: { storeId: number }, update: { $set: Record<string, unknown> }) => {
      const prev = h.integrations.get(filter.storeId) ?? {
        _id: 100 + filter.storeId,
        id: 100 + filter.storeId,
        storeId: filter.storeId,
        createdAt: new Date(),
      };
      h.integrations.set(filter.storeId, { ...prev, ...update.$set });
      return {};
    },
  );

  h.verifyShopConnection.mockResolvedValue({
    name: "ThePlanetSoft",
    myshopifyDomain: "theplanetsoft.myshopify.com",
  });
  h.syncStoreOrders.mockResolvedValue({
    imported: 3,
    updated: 1,
    needsInfo: 0,
    skipped: 0,
    pages: 1,
    truncated: false,
    syncedAt: new Date(),
  });

  pickupRows = [
    {
      pickup_location: "Ahmedabad Warehouse",
      address: "12 GIDC Road",
      city: "Ahmedabad",
      state: "Gujarat",
      pin_code: "380015",
      is_primary_location: 1,
    },
    {
      pickup_location: "Mumbai Warehouse",
      address: "8 Andheri East",
      city: "Mumbai",
      state: "Maharashtra",
      pin_code: "400001",
      is_primary_location: 0,
    },
  ];

  fetchMock = vi.fn((input: string, init: RequestInit) => {
    if (String(input).endsWith("/auth/login")) {
      const { email, password } = JSON.parse(String(init.body)) as {
        email: string;
        password: string;
      };
      // "correct-horse" is what the forms submit; the `password-for-store-N`
      // form is what the saved-integration fixtures decrypt to.
      const known = password === "correct-horse" || /^password-for-store-\d+$/.test(password);
      return Promise.resolve(
        known
          ? reply(200, { token: `token::${email}` })
          : reply(401, { message: "Invalid email or password" }),
      );
    }
    if (String(input).includes("/settings/company/pickup")) {
      return Promise.resolve(reply(200, { data: { shipping_address: pickupRows } }));
    }
    return Promise.resolve(reply(200, {}));
  });
  vi.stubGlobal("fetch", fetchMock);
});

/* ------------------------- Shopify token on update ------------------------ */

describe("the Shopify Admin API token is optional when editing a connected store", () => {
  it("a blank replacement token keeps the existing token untouched", async () => {
    const res = await caller.stores.update({
      id: STORE_A,
      name: "ThePlanetSoft (renamed)",
      logoColor: "#7c3aed",
    });

    expect(res.reauthenticated).toBe(false);
    expect(h.verifyShopConnection).not.toHaveBeenCalled();

    const set = storeSet();
    expect(set).toEqual({ name: "ThePlanetSoft (renamed)", logoColor: "#7c3aed" });
    // The three things a blank field must never do.
    expect(set).not.toHaveProperty("accessTokenEnc");
    expect(set).not.toHaveProperty("apiKeyMasked");
    expect(h.stores.get(STORE_A)!.accessTokenEnc).toBe("enc:shpat_token_for_store_1");
  });

  it("an empty string is treated as 'keep the existing token', not as a token", async () => {
    await caller.stores.update({
      id: STORE_A,
      name: "ThePlanetSoft",
      logoColor: "#0ea5e9",
      accessToken: "",
    });

    expect(h.verifyShopConnection).not.toHaveBeenCalled();
    expect(storeSet()).not.toHaveProperty("accessTokenEnc");
  });

  it("a new token is verified with Shopify and then saved", async () => {
    const res = await caller.stores.update({
      id: STORE_A,
      name: "ThePlanetSoft",
      logoColor: "#0ea5e9",
      accessToken: NEW_TOKEN,
    });

    expect(res.reauthenticated).toBe(true);
    expect(h.verifyShopConnection).toHaveBeenCalledWith({
      domain: "theplanetsoft.myshopify.com",
      accessToken: NEW_TOKEN,
    });

    const set = storeSet();
    expect(set.accessTokenEnc).toBe(`enc:${NEW_TOKEN}`);
    expect(set.apiKeyMasked).toBe("shpat_••••c9d0");
    expect(set.status).toBe("connected");
    // Only the mask may reach the browser.
    expect(String(set.apiKeyMasked)).not.toContain(NEW_TOKEN.slice(0, 12));
  });

  it("a token Shopify rejects is not saved", async () => {
    h.verifyShopConnection.mockRejectedValue(
      new ShopifyError("invalid_token", "Shopify rejected this access token"),
    );

    await expect(
      caller.stores.update({
        id: STORE_A,
        name: "ThePlanetSoft",
        logoColor: "#0ea5e9",
        accessToken: NEW_TOKEN,
      }),
    ).rejects.toThrow(/rejected this access token/i);

    expect(h.storesUpdateOne).not.toHaveBeenCalled();
    expect(h.stores.get(STORE_A)!.accessTokenEnc).toBe("enc:shpat_token_for_store_1");
  });

  it("a store with no saved token cannot be saved without one", async () => {
    await expect(
      caller.stores.update({ id: STORE_NO_TOKEN, name: "Unlinked Store", logoColor: "#0ea5e9" }),
    ).rejects.toThrow(/no Shopify Admin API token saved/i);

    expect(h.storesUpdateOne).not.toHaveBeenCalled();
    expect(h.verifyShopConnection).not.toHaveBeenCalled();
  });

  it("a store with no saved token is repaired by supplying a valid one", async () => {
    const res = await caller.stores.update({
      id: STORE_NO_TOKEN,
      name: "Unlinked Store",
      logoColor: "#0ea5e9",
      accessToken: NEW_TOKEN,
    });

    expect(res.reauthenticated).toBe(true);
    expect(storeSet().accessTokenEnc).toBe(`enc:${NEW_TOKEN}`);
  });

  it("updating one store's token leaves the other store's token alone", async () => {
    await caller.stores.update({
      id: STORE_A,
      name: "ThePlanetSoft",
      logoColor: "#0ea5e9",
      accessToken: NEW_TOKEN,
    });

    expect(h.storesUpdateOne.mock.calls[0][0]).toEqual({ _id: STORE_A });
    expect(h.stores.get(STORE_B)!.accessTokenEnc).toBe("enc:shpat_token_for_store_2");
  });
});

/* --------------------------- Save Changes vs Shiprocket -------------------- */

describe("Save Changes only saves Shopify store settings", () => {
  it("does not touch this store's Shiprocket configuration", async () => {
    h.integrations.set(STORE_A, integrationDoc(STORE_A, "a@example.com", "Ahmedabad Warehouse"));

    await caller.stores.update({ id: STORE_A, name: "Renamed", logoColor: "#0ea5e9" });

    expect(h.integrationUpsert).not.toHaveBeenCalled();
    expect(h.integrationUpdateOne).not.toHaveBeenCalled();
    expect(h.integrationDelete).not.toHaveBeenCalled();
    expect(h.integrations.get(STORE_A)).toMatchObject({
      pickupLocation: "Ahmedabad Warehouse",
      passwordEnc: "enc:password-for-store-1",
      status: "active",
    });
  });

  it("does not require Shiprocket credentials to save a store", async () => {
    await expect(
      caller.stores.update({ id: STORE_A, name: "Renamed", logoColor: "#0ea5e9" }),
    ).resolves.toMatchObject({ ok: true });
  });
});

/* ------------------------------ Shopify sync ------------------------------ */

describe("the existing Shopify sync flow is unchanged", () => {
  it("Sync Now still runs the importer and advances the high-water mark", async () => {
    const res = await caller.stores.syncNow({ id: STORE_A, full: false });

    expect(h.syncStoreOrders).toHaveBeenCalledTimes(1);
    expect(res.imported).toBe(3);
    expect(res.shopDomain).toBe("theplanetsoft.myshopify.com");
    expect(storeSet()).toMatchObject({ lastSyncError: null, status: "connected" });
    // Shipping configuration plays no part in a Shopify sync.
    expect(h.integrationUpsert).not.toHaveBeenCalled();
  });

  it("a full re-sync ignores the stored cursor", async () => {
    await caller.stores.syncNow({ id: STORE_A, full: true });
    expect(h.syncStoreOrders.mock.calls[0][0]).toMatchObject({ lastSyncedAt: null });
  });
});

/* ------------------------------- Shiprocket ------------------------------- */

describe("connecting a Shiprocket account to a store", () => {
  const connect = (storeId: number, email: string, password: string) =>
    caller.shiprocket.save({ storeId, email, password });

  it("valid credentials are verified, then saved encrypted for that store", async () => {
    const res = await connect(STORE_A, "api-a@example.com", "correct-horse");

    // Verified before written.
    const login = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/auth/login"))!;
    expect(JSON.parse(String((login[1] as RequestInit).body))).toEqual({
      email: "api-a@example.com",
      password: "correct-horse",
    });

    const [filter, update] = h.integrationUpsert.mock.calls[0] as [
      { storeId: number },
      { $set: Record<string, unknown> },
    ];
    expect(filter).toEqual({ storeId: STORE_A });
    expect(update.$set).toMatchObject({
      email: "api-a@example.com",
      emailMasked: "ap••••@example.com",
      passwordEnc: "enc:correct-horse",
      status: "active",
    });
    // The plaintext password is never stored.
    expect(update.$set).not.toHaveProperty("password");
    expect(res?.status).toBe("active");
  });

  it("the pickup address comes from the account, not from the form", async () => {
    await connect(STORE_A, "api-a@example.com", "correct-horse");

    // The primary address, read back from Shiprocket, with its own pincode.
    expect(h.integrations.get(STORE_A)).toMatchObject({
      pickupLocation: "Ahmedabad Warehouse",
      pickupPincode: "380015",
    });
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toContainEqual(
      expect.stringContaining("/settings/company/pickup"),
    );
  });

  it("an account with one pickup address uses it even when nothing is marked primary", async () => {
    pickupRows = [
      { pickup_location: "Surat Hub", pin_code: "395003", is_primary_location: 0 },
    ];

    await connect(STORE_A, "api-a@example.com", "correct-horse");

    expect(h.integrations.get(STORE_A)).toMatchObject({
      pickupLocation: "Surat Hub",
      pickupPincode: "395003",
    });
  });

  it("an account with no pickup address is not saved, and says why", async () => {
    pickupRows = [];

    await expect(connect(STORE_A, "api-a@example.com", "correct-horse")).rejects.toThrow(
      /no pickup address/i,
    );
    expect(h.integrationUpsert).not.toHaveBeenCalled();
  });

  it("re-connecting keeps the pickup address this store was already shipping from", async () => {
    h.integrations.set(STORE_A, integrationDoc(STORE_A, "api-a@example.com", "Mumbai Warehouse"));

    await connect(STORE_A, "api-a@example.com", "correct-horse");

    // "Ahmedabad Warehouse" is this account's primary, but the store was not
    // shipping from it, and a password change must not move the warehouse.
    expect(h.integrations.get(STORE_A)).toMatchObject({
      pickupLocation: "Mumbai Warehouse",
      pickupPincode: "400001",
    });
  });

  it("a pickup address the account no longer has falls back to its primary", async () => {
    h.integrations.set(STORE_A, integrationDoc(STORE_A, "api-a@example.com", "Closed Warehouse"));

    await connect(STORE_A, "api-a@example.com", "correct-horse");

    expect(h.integrations.get(STORE_A)).toMatchObject({
      pickupLocation: "Ahmedabad Warehouse",
    });
  });

  it("invalid credentials are rejected and nothing is saved", async () => {
    await expect(connect(STORE_A, "api-a@example.com", "wrong-password")).rejects.toThrow(
      /invalid email or password/i,
    );

    expect(h.integrationUpsert).not.toHaveBeenCalled();
    expect(h.integrations.get(STORE_A)).toBeUndefined();
    // A rejected login never gets as far as reading the account.
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).not.toContainEqual(
      expect.stringContaining("/settings/company/pickup"),
    );
  });

  it("no shipment is created while connecting — only login and the pickup lookup", async () => {
    await connect(STORE_A, "api-a@example.com", "correct-horse");

    const paths = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(paths).toHaveLength(2);
    expect(paths[0]).toMatch(/\/auth\/login$/);
    expect(paths[1]).toMatch(/\/settings\/company\/pickup/);
    expect(paths.some((p) => p.includes("/orders/create"))).toBe(false);
  });

  it("the password never reaches the activity log", async () => {
    await connect(STORE_A, "api-a@example.com", "correct-horse");
    const logged = JSON.stringify(h.logActivity.mock.calls);
    expect(logged).not.toContain("correct-horse");
    expect(logged).not.toContain("token::");
    expect(logged).toContain("ap••••@example.com");
  });

  it("each store keeps its own Shiprocket account", async () => {
    await connect(STORE_A, "api-a@example.com", "correct-horse");
    // Store B's account lists a different warehouse of its own.
    pickupRows = [
      { pickup_location: "Mumbai Warehouse", pin_code: "400001", is_primary_location: 1 },
    ];
    await connect(STORE_B, "api-b@example.com", "correct-horse");

    expect(h.integrations.get(STORE_A)).toMatchObject({
      email: "api-a@example.com",
      pickupLocation: "Ahmedabad Warehouse",
    });
    expect(h.integrations.get(STORE_B)).toMatchObject({
      email: "api-b@example.com",
      pickupLocation: "Mumbai Warehouse",
    });
    // Two upserts, each scoped to its own store.
    expect(h.integrationUpsert.mock.calls.map((c) => c[0])).toEqual([
      { storeId: STORE_A },
      { storeId: STORE_B },
    ]);
  });

  it("disconnecting one store does not affect the other", async () => {
    h.integrations.set(STORE_A, integrationDoc(STORE_A, "api-a@example.com", "Ahmedabad Warehouse"));
    h.integrations.set(STORE_B, integrationDoc(STORE_B, "api-b@example.com", "Mumbai Warehouse"));

    await caller.shiprocket.remove({ storeId: STORE_A });

    expect(h.integrationDelete).toHaveBeenCalledWith({ storeId: STORE_A });
    expect(h.integrations.get(STORE_B)).toMatchObject({ email: "api-b@example.com" });
  });

  it("a store with no Shiprocket account cannot be disconnected", async () => {
    await expect(caller.shiprocket.remove({ storeId: STORE_A })).rejects.toThrow(
      /no Shiprocket account configured/i,
    );
    expect(h.integrationDelete).not.toHaveBeenCalled();
  });
});

describe("choosing which pickup address a store ships from", () => {
  beforeEach(() => {
    h.integrations.set(STORE_A, integrationDoc(STORE_A, "api-a@example.com", "Ahmedabad Warehouse"));
  });

  it("lists the addresses on that store's account, with no credentials in them", async () => {
    const res = await caller.shiprocket.pickupAddresses({ storeId: STORE_A });

    expect(res.map((a) => a.nickname)).toEqual(["Ahmedabad Warehouse", "Mumbai Warehouse"]);
    expect(res[0]).toMatchObject({ pincode: "380015", city: "Ahmedabad", primary: true });
    expect(JSON.stringify(res)).not.toContain("password");
  });

  it("switching address saves the nickname and its pincode together", async () => {
    await caller.shiprocket.setPickup({ storeId: STORE_A, pickupLocation: "Mumbai Warehouse" });

    const [filter, update] = h.integrationUpdateOne.mock.calls[0] as [
      { storeId: number },
      { $set: Record<string, unknown> },
    ];
    expect(filter).toEqual({ storeId: STORE_A });
    expect(update.$set).toMatchObject({
      pickupLocation: "Mumbai Warehouse",
      pickupPincode: "400001",
    });
    // Credentials are untouched by a warehouse change.
    expect(update.$set).not.toHaveProperty("email");
    expect(update.$set).not.toHaveProperty("passwordEnc");
  });

  it("an address the account does not have is refused", async () => {
    await expect(
      caller.shiprocket.setPickup({ storeId: STORE_A, pickupLocation: "Nowhere Depot" }),
    ).rejects.toThrow(/not a pickup address on this Shiprocket account/i);

    expect(h.integrationUpdateOne).not.toHaveBeenCalled();
  });

  it("a store with no Shiprocket account cannot have one set", async () => {
    await expect(
      caller.shiprocket.setPickup({ storeId: STORE_B, pickupLocation: "Mumbai Warehouse" }),
    ).rejects.toThrow(/no Shiprocket account configured/i);
  });
});

describe("Shiprocket credentials never reach the browser", () => {
  it("byStore returns a masked email and neither password nor token", async () => {
    h.integrations.set(STORE_A, integrationDoc(STORE_A, "api-a@example.com", "Ahmedabad Warehouse"));

    const res = await caller.shiprocket.byStore({ storeId: STORE_A });

    expect(res).not.toBeNull();
    expect(Object.keys(res!).sort()).toEqual(
      [
        "createdAt",
        "emailMasked",
        "id",
        "lastError",
        "lastVerifiedAt",
        "pickupLocation",
        "pickupPincode",
        "status",
        "storeId",
        "updatedAt",
      ].sort(),
    );
    const serialised = JSON.stringify(res);
    expect(serialised).not.toContain("password");
    expect(serialised).not.toContain("api-a@example.com");
    expect(res!.emailMasked).toBe("ap••••@example.com");
  });

  it("the value returned straight after connecting is equally stripped", async () => {
    const res = await caller.shiprocket.save({
      storeId: STORE_A,
      email: "api-a@example.com",
      password: "correct-horse",
    });

    const serialised = JSON.stringify(res);
    expect(serialised).not.toContain("correct-horse");
    expect(serialised).not.toContain("api-a@example.com");
  });

  it("byStore is null for a store with no Shiprocket account", async () => {
    await expect(caller.shiprocket.byStore({ storeId: STORE_B })).resolves.toBeNull();
  });
});
