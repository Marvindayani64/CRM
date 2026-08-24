import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Order, Shipment } from "@db/schema";

/**
 * The ship workflow itself: which Shiprocket account an order resolves to, and
 * the idempotency that stops a second Ship click creating a second Shiprocket
 * order.
 *
 * The database and the HTTP client are both mocked — no Mongo connection, no
 * network call, and no real Shiprocket order is ever created.
 */

/* --------------------------------- Mocks ---------------------------------- */

type Lean<T> = { lean: () => Promise<T> };
const lean = <T,>(value: T): Lean<T> => ({ lean: async () => value });

const shipmentFindOne = vi.fn();
const shipmentUpsert = vi.fn();
const integrationFindOne = vi.fn();
const logActivity = vi.fn();

vi.mock("@db/models", () => ({
  // `toApi` only renames `_id` → `id`; the fixtures below already use `id`.
  toApi: <T,>(v: T): T => v,
  Shipments: {
    findOne: (...args: unknown[]) => shipmentFindOne(...args),
    findOneAndUpdate: (...args: unknown[]) => shipmentUpsert(...args),
  },
  OrderItems: { find: () => lean([]) },
  ShiprocketIntegrations: {
    findOne: (...args: unknown[]) => integrationFindOne(...args),
  },
  Stores: { findById: () => ({ select: () => lean({ name: "Ethnic Elegance" }) }) },
}));

vi.mock("../helpers", () => ({ logActivity: (...a: unknown[]) => logActivity(...a) }));

// Decryption is exercised for real in the crypto module; here it is a stub so
// the fixtures do not need a matching APP_SECRET.
vi.mock("../lib/crypto", () => ({
  decryptSecret: (v: string) => v.replace(/^enc:/, ""),
  encryptSecret: (v: string) => `enc:${v}`,
  maskEmail: (v: string) => v,
}));

/* -------------------------------- Fixtures -------------------------------- */

const STORE_A = 1;
const STORE_B = 2;

function order(overrides: Partial<Order> = {}): Order {
  return {
    id: 42,
    shopifyOrderId: "9049351225650",
    shopifyGid: null,
    orderNumber: "#EE-1001",
    storeId: STORE_A,
    shopifyCustomerId: null,
    customerName: "Priya Nair",
    customerPhone: "9810010002",
    customerEmail: "priya@example.com",
    address1: "12 Residency Road",
    address2: null,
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
    shopifyFulfillmentStatus: null,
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

const user = { id: 1, name: "Aarav Shah", role: "admin" } as never;

const INTEGRATION_A = {
  _id: 10,
  storeId: STORE_A,
  email: "store-a@example.com",
  passwordEnc: "enc:password-for-store-a",
  emailMasked: "st••••@example.com",
  pickupLocation: "Ahmedabad Warehouse",
  pickupPincode: "380015",
  status: "active",
  lastVerifiedAt: null,
  lastError: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};
const INTEGRATION_B = {
  ...INTEGRATION_A,
  _id: 11,
  storeId: STORE_B,
  email: "store-b@example.com",
  passwordEnc: "enc:password-for-store-b",
  pickupLocation: "Mumbai Warehouse",
};

/** `ShiprocketIntegrations.findOne({storeId}).select(...).lean()` */
function integrationsFor(rows: Array<typeof INTEGRATION_A>) {
  integrationFindOne.mockImplementation((filter: { storeId: number }) => ({
    select: () => lean(rows.find((r) => r.storeId === filter.storeId) ?? null),
  }));
}

function shipmentIs(value: Partial<Shipment> | null) {
  shipmentFindOne.mockReturnValue(lean(value));
}

/** Fresh modules per test — the token cache and the in-flight map are global. */
async function load() {
  vi.resetModules();
  return {
    shipping: await import("./shiprocketShipping"),
    shiprocket: await import("../lib/shiprocket"),
  };
}

let fetchMock: ReturnType<typeof vi.fn>;

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const CREATE_OK = { order_id: 78330173, shipment_id: 77784302, status: "NEW", awb_code: "" };
const ASSIGN_OK = {
  awb_assign_status: 1,
  response: {
    data: { awb_code: "1091116116564", courier_company_id: 51, courier_name: "Delhivery Surface" },
  },
};

type Call = [string, RequestInit];
const PICKUP_OK = {
  pickup_status: 1,
  response: { pickup_scheduled_date: "2026-08-25 14:00", pickup_token_number: "Reference No: 5512" },
};

const isLogin = (c: Call) => String(c[0]).endsWith("/auth/login");
const isCreate = (c: Call) => String(c[0]).includes("/orders/create/adhoc");
const isAssign = (c: Call) => String(c[0]).includes("/courier/assign/awb");
const isPickup = (c: Call) => String(c[0]).includes("/courier/generate/pickup");
const bodyOf = (c: Call) => JSON.parse(String(c[1].body)) as Record<string, unknown>;

/** Route each Shiprocket endpoint to its own canned response. */
function routeApi(
  overrides: {
    assign?: unknown;
    pickup?: unknown;
    pickupStatus?: number;
    manifest?: unknown;
    label?: unknown;
    invoice?: unknown;
    track?: unknown;
  } = {},
) {
  fetchMock.mockImplementation((input: string, init: RequestInit) => {
    const u = String(input);
    if (u.endsWith("/auth/login")) {
      const { email } = JSON.parse(String(init.body)) as { email: string };
      return Promise.resolve(reply(200, { token: `token::${email}` }));
    }
    if (u.includes("/courier/assign/awb")) {
      return Promise.resolve(reply(200, overrides.assign ?? ASSIGN_OK));
    }
    if (u.includes("/courier/generate/pickup")) {
      return Promise.resolve(reply(overrides.pickupStatus ?? 200, overrides.pickup ?? PICKUP_OK));
    }
    if (u.includes("/manifests/generate")) {
      return Promise.resolve(
        reply(200, overrides.manifest ?? { status: 1, manifest_url: "https://sr.test/manifest.pdf" }),
      );
    }
    if (u.includes("/courier/generate/label")) {
      return Promise.resolve(
        reply(200, overrides.label ?? { label_created: 1, label_url: "https://sr.test/label.pdf" }),
      );
    }
    if (u.includes("/orders/print/invoice")) {
      return Promise.resolve(
        reply(200, overrides.invoice ?? { is_invoice_created: true, invoice_url: "https://sr.test/inv.pdf" }),
      );
    }
    if (u.includes("/courier/track/awb/")) {
      return Promise.resolve(reply(200, overrides.track ?? TRACK_OK));
    }
    return Promise.resolve(reply(200, CREATE_OK));
  });
}

const TRACK_OK = {
  tracking_data: {
    track_status: 1,
    shipment_track: [
      {
        current_status: "In Transit",
        courier_name: "Delhivery Surface",
        edd: "2026-08-27",
        delivered_date: null,
      },
    ],
    shipment_track_activities: [
      { date: "2026-08-24 10:00", status: "PKD", activity: "Picked up", location: "Ahmedabad" },
      { date: "2026-08-24 22:10", status: "IT", activity: "In transit", location: "Bhiwandi" },
    ],
    track_url: "https://sr.test/track/1091116116564",
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  shipmentUpsert.mockResolvedValue({});
  shipmentIs(null);
  integrationsFor([INTEGRATION_A, INTEGRATION_B]);

  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  routeApi();
});

/* --------------------------------- Tests ---------------------------------- */

describe("an order ships on its own store's Shiprocket account", () => {
  it("store A's order uses store A's credentials and pickup location", async () => {
    const { shipping } = await load();
    await shipping.shipOrder(order({ storeId: STORE_A }), user);

    const calls = fetchMock.mock.calls as Call[];
    expect(bodyOf(calls.find(isLogin)!)).toEqual({
      email: "store-a@example.com",
      password: "password-for-store-a",
    });
    expect(bodyOf(calls.find((c) => !isLogin(c))!).pickup_location).toBe("Ahmedabad Warehouse");
  });

  it("store B's order uses store B's credentials and pickup location", async () => {
    const { shipping } = await load();
    await shipping.shipOrder(order({ id: 43, storeId: STORE_B }), user);

    const calls = fetchMock.mock.calls as Call[];
    expect(bodyOf(calls.find(isLogin)!)).toEqual({
      email: "store-b@example.com",
      password: "password-for-store-b",
    });
    expect(bodyOf(calls.find((c) => !isLogin(c))!).pickup_location).toBe("Mumbai Warehouse");
  });

  it("two stores shipping in the same process keep separate tokens", async () => {
    const { shipping } = await load();
    await shipping.shipOrder(order({ id: 42, storeId: STORE_A }), user);
    await shipping.shipOrder(order({ id: 43, storeId: STORE_B }), user);

    const creates = (fetchMock.mock.calls as Call[]).filter(isCreate);
    const authOf = (c: Call) => (c[1].headers as Record<string, string>).Authorization;
    expect(authOf(creates[0])).toBe("Bearer token::store-a@example.com");
    expect(authOf(creates[1])).toBe("Bearer token::store-b@example.com");
  });

  it("returns the store id it actually shipped on", async () => {
    const { shipping } = await load();
    const res = await shipping.shipOrder(order({ id: 43, storeId: STORE_B }), user);
    expect(res.storeId).toBe(STORE_B);
  });
});

describe("configuration failures", () => {
  it("a store with no Shiprocket integration fails with a clear error", async () => {
    const { shipping, shiprocket } = await load();
    integrationsFor([INTEGRATION_B]); // store A is not configured

    const err = await shipping.shipOrder(order({ storeId: STORE_A }), user).catch((e) => e);

    expect(err).toBeInstanceOf(shiprocket.ShiprocketError);
    expect(err.code).toBe("not_configured");
    expect(err.message).toMatch(/No Shiprocket account is connected/i);
    // Crucially: it did not silently fall back to store B's account.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a disabled integration is refused rather than used", async () => {
    const { shipping } = await load();
    integrationsFor([{ ...INTEGRATION_A, status: "disabled" }]);

    const err = await shipping.shipOrder(order({ storeId: STORE_A }), user).catch((e) => e);
    expect(err.code).toBe("not_configured");
    expect(err.message).toMatch(/disabled/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("an integration with no pickup location is refused before any API call", async () => {
    const { shipping } = await load();
    integrationsFor([{ ...INTEGRATION_A, pickupLocation: "" }]);

    const err = await shipping.shipOrder(order({ storeId: STORE_A }), user).catch((e) => e);
    expect(err.code).toBe("not_configured");
    expect(err.message).toMatch(/pickup location/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("records the failure against the shipment so Retry shows the real reason", async () => {
    const { shipping } = await load();
    integrationsFor([]);

    await shipping.shipOrder(order(), user).catch(() => {});

    const [, update] = shipmentUpsert.mock.calls[0];
    expect(update.$set.lastError).toMatch(/No Shiprocket account is connected/i);
    expect(update.$set.attemptCount).toBe(1);
    // No invented ids on the failure path.
    expect(update.$set).not.toHaveProperty("awb");
    expect(update.$set).not.toHaveProperty("shiprocketOrderId");
  });
});

describe("idempotency", () => {
  it("a fully shipped order touches Shiprocket not at all", async () => {
    const { shipping } = await load();
    shipmentIs({
      id: 5,
      orderId: 42,
      shiprocketOrderId: "78330173",
      shiprocketShipmentId: "77784302",
      awb: "1091116116564",
      courierId: "51",
      courier: "Delhivery Surface",
      // "Fully shipped" means the pickup is booked too, not just an AWB.
      pickupStatus: "scheduled",
      pickupScheduledDate: "2026-08-25",
      attemptCount: 1,
    } as Shipment);

    const res = await shipping.shipOrder(order(), user);

    expect(res.alreadyShipped).toBe(true);
    expect(res.awb).toBe("1091116116564");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(shipmentUpsert).not.toHaveBeenCalled();
  });

  it("resumes at the AWB step without re-creating the Shiprocket order", async () => {
    const { shipping } = await load();
    // Created last time, but AWB assignment failed.
    shipmentIs({
      id: 5,
      orderId: 42,
      shiprocketOrderId: "78330173",
      shiprocketShipmentId: "77784302",
      awb: null,
      courier: null,
      attemptCount: 1,
    } as Shipment);

    const res = await shipping.shipOrder(order(), user);

    const calls = fetchMock.mock.calls as Call[];
    expect(calls.filter(isCreate)).toHaveLength(0);
    expect(calls.filter(isAssign)).toHaveLength(1);
    // It assigned against the shipment id already on file.
    expect(bodyOf(calls.find(isAssign)!).shipment_id).toBe("77784302");
    expect(res.alreadyCreated).toBe(true);
    expect(res.awb).toBe("1091116116564");
  });

  it("a double click makes one Shiprocket order and one AWB, not two", async () => {
    const { shipping } = await load();
    const o = order();

    const [first, second] = await Promise.all([
      shipping.shipOrder(o, user),
      shipping.shipOrder(o, user),
    ]);

    const calls = fetchMock.mock.calls as Call[];
    expect(calls.filter(isCreate)).toHaveLength(1);
    // The important one: an AWB is booked courier capacity.
    expect(calls.filter(isAssign)).toHaveLength(1);
    expect(first).toEqual(second);
  });

  it("stores the real ids from create, with awb still null at that point", async () => {
    const { shipping } = await load();
    await shipping.shipOrder(order(), user);

    const created = shipmentUpsert.mock.calls.find(
      (c) => c[1].$set.shiprocketOrderId !== undefined,
    )![1].$set;
    expect(created.shiprocketOrderId).toBe("78330173");
    expect(created.shiprocketShipmentId).toBe("77784302");
    expect(created.awb).toBeNull();
    expect(created.courier).toBeNull();
    expect(created.lastError).toBeNull();
  });

  it("stores the real AWB and courier from the assign step", async () => {
    const { shipping } = await load();
    const res = await shipping.shipOrder(order(), user);

    const assigned = shipmentUpsert.mock.calls.find((c) => c[1].$set.awb)![1].$set;
    expect(assigned.awb).toBe("1091116116564");
    expect(assigned.courierId).toBe("51");
    expect(assigned.courier).toBe("Delhivery Surface");
    expect(assigned.awbAssignedAt).toBeInstanceOf(Date);
    expect(res.awb).toBe("1091116116564");
  });

  it("passes a chosen courier through to assign/awb", async () => {
    const { shipping } = await load();
    await shipping.shipOrder(order(), user, { courierId: "12" });

    const assign = (fetchMock.mock.calls as Call[]).find(isAssign)!;
    expect(bodyOf(assign).courier_id).toBe("12");
  });

  it("leaves the order without an AWB when assignment fails, ready to resume", async () => {
    const { shipping } = await load();
    routeApi({ assign: { awb_assign_status: 0, message: "Courier not available for this pincode" } });

    const err = await shipping.shipOrder(order(), user).catch((e) => e);

    expect(err.code).toBe("invalid_request");
    // The create result was still persisted, so a retry resumes at the AWB step.
    const sets = shipmentUpsert.mock.calls.map((c) => c[1].$set);
    expect(sets.some((s) => s.shiprocketOrderId === "78330173")).toBe(true);
    expect(sets.at(-1)!.lastError).toContain("Courier not available");
    expect(sets.every((s) => !s.awb)).toBe(true);
  });

  it("never writes a placeholder id or courier", async () => {
    const { shipping } = await load();
    await shipping.shipOrder(order(), user);

    const written = JSON.stringify(shipmentUpsert.mock.calls.map((c) => c[1]));
    expect(written).not.toMatch(/PENDING|N\/A|—/);
  });

  it("a retry after a failure counts up rather than restarting at one", async () => {
    const { shipping } = await load();
    shipmentIs({ id: 5, orderId: 42, shiprocketOrderId: null, attemptCount: 2 } as Shipment);

    await shipping.shipOrder(order(), user);

    expect(shipmentUpsert.mock.calls.at(-1)![1].$set.attemptCount).toBe(3);
  });
});

describe("audit logging", () => {
  it("never writes credentials or tokens into the activity log", async () => {
    const { shipping } = await load();
    await shipping.shipOrder(order(), user);

    const logged = JSON.stringify(logActivity.mock.calls);
    expect(logged).not.toContain("password-for-store-a");
    expect(logged).not.toContain("token::");
    expect(logged).not.toContain("Bearer");
  });

  it("records which Shiprocket order and pickup location were used", async () => {
    const { shipping } = await load();
    await shipping.shipOrder(order(), user);

    const created = logActivity.mock.calls
      .map((c) => c[0])
      .find((a) => a.action === "Shiprocket order created");
    expect(created.newValue).toBe("78330173");
    expect(created.details).toContain("Ahmedabad Warehouse");
  });
});

/* ------------------------------ Pickup (step 3) --------------------------- */

describe("pickup", () => {
  it("books a pickup for the shipment after the AWB is assigned", async () => {
    const { shipping } = await load();
    const res = await shipping.shipOrder(order(), user);

    const pickup = (fetchMock.mock.calls as Call[]).find(isPickup)!;
    expect(bodyOf(pickup)).toEqual({ shipment_id: ["77784302"] });
    expect(res.pickupScheduledDate).toBe("2026-08-25 14:00");
    expect(res.pickupTokenNumber).toBe("Reference No: 5512");
  });

  it("runs the three steps in order", async () => {
    const { shipping } = await load();
    await shipping.shipOrder(order(), user);

    const seq = (fetchMock.mock.calls as Call[])
      .filter((c) => !isLogin(c))
      .map((c) => (isCreate(c) ? "create" : isAssign(c) ? "assign" : isPickup(c) ? "pickup" : "?"));
    expect(seq).toEqual(["create", "assign", "pickup"]);
  });

  it("does not re-book a pickup that is already scheduled", async () => {
    const { shipping } = await load();
    shipmentIs({
      id: 5,
      orderId: 42,
      shiprocketOrderId: "78330173",
      shiprocketShipmentId: "77784302",
      awb: "1091116116564",
      courier: "Delhivery Surface",
      pickupStatus: "scheduled",
      pickupScheduledDate: "2026-08-25",
      attemptCount: 1,
    } as Shipment);

    await shipping.shipOrder(order(), user);
    expect((fetchMock.mock.calls as Call[]).filter(isPickup)).toHaveLength(0);
  });

  it("resumes at the pickup step when only that failed last time", async () => {
    const { shipping } = await load();
    shipmentIs({
      id: 5,
      orderId: 42,
      shiprocketOrderId: "78330173",
      shiprocketShipmentId: "77784302",
      awb: "1091116116564",
      courier: "Delhivery Surface",
      pickupStatus: "not_requested",
      attemptCount: 2,
    } as Shipment);

    await shipping.shipOrder(order(), user);

    const calls = fetchMock.mock.calls as Call[];
    expect(calls.filter(isCreate)).toHaveLength(0);
    expect(calls.filter(isAssign)).toHaveLength(0);
    expect(calls.filter(isPickup)).toHaveLength(1);
  });

  it("treats Shiprocket's 'already in pickup queue' as success, not failure", async () => {
    const { shipping } = await load();
    routeApi({
      pickupStatus: 422,
      pickup: { message: "Already in pickup queue for this shipment" },
    });

    const res = await shipping.shipOrder(order(), user);

    expect(res.awb).toBe("1091116116564");
    const set = shipmentUpsert.mock.calls.map((c) => c[1].$set).at(-1)!;
    expect(set.pickupStatus).toBe("scheduled");
    expect(set.lastError).toBeNull();
  });

  it("a double click books one pickup, not two", async () => {
    const { shipping } = await load();
    const o = order();

    await Promise.all([shipping.shipOrder(o, user), shipping.shipOrder(o, user)]);

    expect((fetchMock.mock.calls as Call[]).filter(isPickup)).toHaveLength(1);
  });
});

/* --------------------------- Documents and tracking ----------------------- */

describe("label and invoice", () => {
  const shipped = {
    id: 5,
    orderId: 42,
    shiprocketOrderId: "78330173",
    shiprocketShipmentId: "77784302",
    awb: "1091116116564",
    labelUrl: null,
    invoiceUrl: null,
  } as Shipment;

  it("generates a label and caches the URL on the shipment", async () => {
    const { shipping } = await load();
    shipmentIs(shipped);

    const url = await shipping.fetchLabel(order(), user);

    expect(url).toBe("https://sr.test/label.pdf");
    expect(bodyOf((fetchMock.mock.calls as Call[]).find((c) => String(c[0]).includes("/generate/label"))!))
      .toEqual({ shipment_id: ["77784302"] });
    expect(shipmentUpsert.mock.calls.at(-1)![1].$set.labelUrl).toBe("https://sr.test/label.pdf");
  });

  it("serves a cached label without asking Shiprocket again", async () => {
    const { shipping } = await load();
    shipmentIs({ ...shipped, labelUrl: "https://sr.test/existing.pdf" });

    const url = await shipping.fetchLabel(order(), user);

    expect(url).toBe("https://sr.test/existing.pdf");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a label before an AWB exists", async () => {
    const { shipping } = await load();
    shipmentIs({ ...shipped, awb: null });

    const err = await shipping.fetchLabel(order(), user).catch((e) => e);
    expect(err.message).toMatch(/AWB/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("generates an invoice from the Shiprocket order id", async () => {
    const { shipping } = await load();
    shipmentIs(shipped);

    const url = await shipping.fetchInvoice(order(), user);

    expect(url).toBe("https://sr.test/inv.pdf");
    expect(bodyOf((fetchMock.mock.calls as Call[]).find((c) => String(c[0]).includes("/print/invoice"))!))
      .toEqual({ ids: ["78330173"] });
  });

  it("uses the order's own store account for documents", async () => {
    const { shipping } = await load();
    shipmentIs(shipped);

    await shipping.fetchLabel(order({ storeId: STORE_B }), user);

    const call = (fetchMock.mock.calls as Call[]).find((c) => String(c[0]).includes("/generate/label"))!;
    expect((call[1].headers as Record<string, string>).Authorization).toBe(
      "Bearer token::store-b@example.com",
    );
  });
});

describe("tracking", () => {
  const withAwb = {
    id: 5,
    orderId: 42,
    shiprocketShipmentId: "77784302",
    awb: "1091116116564",
    courier: "Delhivery Surface",
  } as Shipment;

  it("maps the courier's status onto the CRM shipment status", async () => {
    const { shipping } = await load();
    shipmentIs(withAwb);

    const res = await shipping.refreshTracking(order());

    expect(res.currentStatus).toBe("In Transit");
    expect(res.activities).toHaveLength(2);
    const set = shipmentUpsert.mock.calls.at(-1)![1].$set;
    expect(set.shipmentStatus).toBe("in_transit");
    expect(set.trackingUrl).toBe("https://sr.test/track/1091116116564");
    expect(set.expectedDelivery).toBe("2026-08-27");
    expect(set.lastTrackedAt).toBeInstanceOf(Date);
  });

  it("leaves the stored status alone when the courier status is unrecognised", async () => {
    const { shipping } = await load();
    shipmentIs(withAwb);
    routeApi({
      track: { tracking_data: { shipment_track: [{ current_status: "Something New" }] } },
    });

    await shipping.refreshTracking(order());

    // No guess: shipmentStatus is simply not written.
    expect(shipmentUpsert.mock.calls.at(-1)![1].$set).not.toHaveProperty("shipmentStatus");
  });

  it("an unscanned AWB is reported as empty, not as an error", async () => {
    const { shipping } = await load();
    shipmentIs(withAwb);
    routeApi({ track: { tracking_data: { track_status: 0, shipment_track: [] } } });

    const res = await shipping.refreshTracking(order());

    expect(res.currentStatus).toBeNull();
    expect(res.activities).toEqual([]);
  });

  it("refuses to track a shipment with no AWB", async () => {
    const { shipping } = await load();
    shipmentIs({ ...withAwb, awb: null });

    const err = await shipping.refreshTracking(order()).catch((e) => e);
    expect(err.message).toMatch(/no AWB/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
