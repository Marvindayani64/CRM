import { Schema } from "mongoose";

/**
 * MongoDB schema definitions.
 *
 * Documents keep a *numeric* `_id` (allocated from the `counters` collection,
 * see `db/counters.ts`) rather than an ObjectId. That preserves the integer ids
 * the tRPC contracts and the React frontend already speak (`z.number()`), so
 * the API surface is byte-for-byte identical to the previous MySQL build.
 *
 * Relations are declared separately in `db/relations.ts` as populated virtuals
 * and attached before the models are compiled in `db/models.ts`.
 */

/* --------------------------------- Enums ---------------------------------- */

export const ROLES = ["admin", "manager", "operations", "viewer"] as const;
export const USER_STATUSES = ["active", "inactive"] as const;
export const STORE_STATUSES = ["connected", "disabled", "error"] as const;
export const ORDER_STATUSES = [
  "new",
  "processing",
  "shipment_created",
  "fulfilled",
  "manifested",
  "scanned",
  "completed",
  "cancelled",
] as const;
export const PAYMENT_STATUSES = ["paid", "pending", "cod"] as const;
export const REFUND_STATUSES = ["none", "pending", "processed"] as const;
export const SHIPMENT_STATUSES = [
  "created",
  "pickup_scheduled",
  "in_transit",
  "out_for_delivery",
  "delivered",
] as const;
export const MANIFEST_STATUSES = ["open", "closed"] as const;
/** Whether a courier pickup has been booked for a shipment. */
export const PICKUP_STATUSES = ["not_requested", "scheduled"] as const;
/** Whether Shiprocket has produced a manifest document covering a shipment. */
export const SHIPMENT_MANIFEST_STATUSES = ["not_generated", "generated"] as const;
/** Whether a store's Shiprocket account is available for shipping. */
export const SHIPROCKET_INTEGRATION_STATUSES = ["active", "disabled"] as const;

export type Role = (typeof ROLES)[number];
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export type RefundStatus = (typeof REFUND_STATUSES)[number];
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];
export type ManifestStatus = (typeof MANIFEST_STATUSES)[number];
export type PickupStatus = (typeof PICKUP_STATUSES)[number];
export type ShipmentManifestStatus = (typeof SHIPMENT_MANIFEST_STATUSES)[number];
export type ShiprocketIntegrationStatus = (typeof SHIPROCKET_INTEGRATION_STATUSES)[number];

/**
 * Shared options. Each schema declares `_id: { type: Number }` itself, which
 * tells Mongoose not to auto-add an ObjectId. `id: false` suppresses the
 * built-in `id` string virtual — routers get their numeric `id` from the
 * `toApi()` serializer in `db/models.ts` instead.
 */
const base = { versionKey: false as const, id: false as const };

/* ---------------------------------- Users --------------------------------- */

export const userSchema = new Schema<UserDoc>(
  {
    _id: { type: Number },
    name: { type: String, required: true, maxlength: 255 },
    email: { type: String, required: true, maxlength: 320, unique: true },
    phone: { type: String, maxlength: 32, default: null },
    passwordHash: { type: String, required: true, maxlength: 255 },
    role: { type: String, enum: ROLES, required: true, default: "operations" },
    status: { type: String, enum: USER_STATUSES, required: true, default: "active" },
    avatarColor: { type: String, maxlength: 16, required: true, default: "#6366f1" },
    lastLoginAt: { type: Date, default: null },
    createdAt: { type: Date, required: true, default: () => new Date() },
  },
  { ...base, collection: "users" },
);
userSchema.index({ role: 1 }, { name: "users_role_idx" });

export type User = {
  id: number;
  name: string;
  email: string;
  phone: string | null;
  passwordHash: string;
  role: Role;
  status: (typeof USER_STATUSES)[number];
  avatarColor: string;
  lastLoginAt: Date | null;
  createdAt: Date;
};

/* --------------------------------- Stores --------------------------------- */

export const storeSchema = new Schema<StoreDoc>(
  {
    _id: { type: Number },
    name: { type: String, required: true, maxlength: 255 },
    domain: { type: String, required: true, maxlength: 255, unique: true },
    apiKeyMasked: { type: String, maxlength: 64, default: null },
    /**
     * Shopify Admin API access token, AES-256-GCM encrypted (see
     * `api/lib/crypto.ts`). `select: false` keeps it out of every query result
     * unless a caller explicitly asks for it with `.select("+accessTokenEnc")`,
     * so it cannot reach the client by accident.
     */
    accessTokenEnc: { type: String, default: null, select: false },
    /** Shop name as reported by Shopify at connection time. */
    shopName: { type: String, maxlength: 255, default: null },
    status: { type: String, enum: STORE_STATUSES, required: true, default: "connected" },
    logoColor: { type: String, maxlength: 16, required: true, default: "#0ea5e9" },
    /** Last time a sync was attempted (successful or not). */
    lastSyncAt: { type: Date, default: null },
    /**
     * High-water mark for incremental sync: the `updated_at` of the newest
     * order seen in the last *successful* sync. Only advanced on success.
     */
    lastSyncedAt: { type: Date, default: null },
    /** Message from the most recent failed sync, cleared on success. */
    lastSyncError: { type: String, maxlength: 500, default: null },
    createdAt: { type: Date, required: true, default: () => new Date() },
  },
  { ...base, collection: "stores" },
);

export type Store = {
  id: number;
  name: string;
  domain: string;
  apiKeyMasked: string | null;
  /** Encrypted; never selected by default and never sent to the client. */
  accessTokenEnc?: string | null;
  shopName: string | null;
  status: (typeof STORE_STATUSES)[number];
  logoColor: string;
  lastSyncAt: Date | null;
  lastSyncedAt: Date | null;
  lastSyncError: string | null;
  createdAt: Date;
};

/* --------------------------------- Orders --------------------------------- */

export const orderSchema = new Schema<OrderDoc>(
  {
    _id: { type: Number },
    /** Numeric legacy id, kept for display ("Shopify #123") and search. */
    shopifyOrderId: { type: String, required: true, maxlength: 64 },
    /**
     * Shopify's canonical global id, e.g. `gid://shopify/Order/9049351225650`.
     * This is the external identity used for idempotent sync. Null on demo/seed
     * orders that never came from Shopify.
     */
    shopifyGid: { type: String, maxlength: 128, default: null },
    orderNumber: { type: String, required: true, maxlength: 32 },
    storeId: { type: Number, required: true, ref: "Store" },
    /**
     * Shopify's customer GID. The identity used to group repeat customers —
     * name and phone are not stable enough to group on. Null for orders that
     * predate this field or that Shopify recorded with no customer.
     */
    shopifyCustomerId: { type: String, maxlength: 128, default: null },
    customerName: { type: String, default: "", maxlength: 255 },
    // Address and phone are intentionally NOT `required`: Mongoose rejects an
    // empty string for a required String, and real Shopify orders can legitimately
    // arrive with no shipping address or phone (digital goods, POS, abandoned
    // details). Such orders are imported and `orders.ship` is what refuses to
    // ship them — dropping them at import would be silent data loss.
    customerPhone: { type: String, default: "", maxlength: 32 },
    customerEmail: { type: String, maxlength: 320, default: null },
    address1: { type: String, default: "", maxlength: 255 },
    address2: { type: String, maxlength: 255, default: null },
    city: { type: String, default: "", maxlength: 128 },
    state: { type: String, default: "", maxlength: 128 },
    pincode: { type: String, default: "", maxlength: 16 },
    country: { type: String, required: true, maxlength: 64, default: "India" },
    orderDate: { type: Date, required: true },
    paymentMethod: { type: String, required: true, maxlength: 64, default: "prepaid" },
    paymentStatus: { type: String, enum: PAYMENT_STATUSES, required: true, default: "paid" },
    refundStatus: { type: String, enum: REFUND_STATUSES, required: true, default: "none" },
    totalAmount: { type: Number, required: true },
    /** Shopify's currency for the order, e.g. "INR". */
    currencyCode: { type: String, maxlength: 8, default: null },
    /** Shopify's own fulfillment status, kept verbatim (FULFILLED, UNFULFILLED, …). */
    shopifyFulfillmentStatus: { type: String, maxlength: 32, default: null },
    status: { type: String, enum: ORDER_STATUSES, required: true, default: "new" },
    assignedToId: { type: Number, default: null, ref: "User" },
    assignedAt: { type: Date, default: null },
    assignedById: { type: Number, default: null, ref: "User" },
    cancelReason: { type: String, maxlength: 255, default: null },
    cancelledAt: { type: Date, default: null },
    fulfilledAt: { type: Date, default: null },
    /**
     * False when any field Shiprocket needs (name, phone, address1, city,
     * state, pincode) is blank. Shopify does not guarantee these, so such
     * orders are imported and flagged rather than skipped; `orders.ship`
     * refuses to ship them.
     */
    addressComplete: { type: Boolean, required: true, default: true },
    createdAt: { type: Date, required: true, default: () => new Date() },
    updatedAt: { type: Date, required: true, default: () => new Date() },
  },
  { ...base, collection: "orders" },
);
orderSchema.index({ storeId: 1, orderNumber: 1 }, { name: "orders_store_order_idx", unique: true });
/**
 * Idempotency key for Shopify sync: one CRM order per Shopify order, per store.
 * Re-running "Sync Now" updates the existing document instead of duplicating it.
 */
orderSchema.index(
  { storeId: 1, shopifyOrderId: 1 },
  { name: "orders_store_shopify_idx", unique: true },
);
/**
 * The real idempotency key for Shopify sync. Partial so the demo/seed orders,
 * which have no GID, are excluded rather than colliding on null.
 */
orderSchema.index(
  { storeId: 1, shopifyGid: 1 },
  {
    name: "orders_store_gid_idx",
    unique: true,
    partialFilterExpression: { shopifyGid: { $type: "string" } },
  },
);
orderSchema.index({ addressComplete: 1 }, { name: "orders_address_complete_idx" });
/** Grouping key for the repeat-customer report. */
orderSchema.index(
  { storeId: 1, shopifyCustomerId: 1 },
  { name: "orders_store_customer_idx" },
);
orderSchema.index({ status: 1 }, { name: "orders_status_idx" });
orderSchema.index({ storeId: 1 }, { name: "orders_store_idx" });
orderSchema.index({ assignedToId: 1 }, { name: "orders_assigned_idx" });
orderSchema.index({ orderDate: 1 }, { name: "orders_date_idx" });

// MySQL's `ON UPDATE CURRENT_TIMESTAMP` for `orders.updatedAt` is applied by the
// `updateOrder`/`updateOrders` helpers in `db/models.ts` rather than by schema
// middleware, so the timestamp is set in the same `$set` as the change itself.

export type Order = {
  id: number;
  shopifyOrderId: string;
  shopifyGid: string | null;
  orderNumber: string;
  storeId: number;
  shopifyCustomerId: string | null;
  customerName: string;
  customerPhone: string;
  customerEmail: string | null;
  address1: string;
  address2: string | null;
  city: string;
  state: string;
  pincode: string;
  country: string;
  orderDate: Date;
  paymentMethod: string;
  paymentStatus: PaymentStatus;
  refundStatus: RefundStatus;
  totalAmount: number;
  currencyCode: string | null;
  shopifyFulfillmentStatus: string | null;
  status: OrderStatus;
  assignedToId: number | null;
  assignedAt: Date | null;
  assignedById: number | null;
  cancelReason: string | null;
  cancelledAt: Date | null;
  fulfilledAt: Date | null;
  addressComplete: boolean;
  createdAt: Date;
  updatedAt: Date;
};

/* ------------------------------- Order items ------------------------------ */

export const orderItemSchema = new Schema<OrderItemDoc>(
  {
    _id: { type: Number },
    orderId: { type: Number, required: true, ref: "Order" },
    productName: { type: String, required: true, maxlength: 255 },
    sku: { type: String, required: true, maxlength: 64 },
    size: { type: String, required: true, maxlength: 16 },
    color: { type: String, required: true, maxlength: 64 },
    quantity: { type: Number, required: true, default: 1 },
    price: { type: Number, required: true },
    imageUrl: { type: String, maxlength: 512, default: null },
  },
  { ...base, collection: "order_items" },
);
orderItemSchema.index({ orderId: 1 }, { name: "items_order_idx" });

export type OrderItem = {
  id: number;
  orderId: number;
  productName: string;
  sku: string;
  size: string;
  color: string;
  quantity: number;
  price: number;
  imageUrl: string | null;
};

/* -------------------------------- Shipments ------------------------------- */

export const shipmentSchema = new Schema<ShipmentDoc>(
  {
    _id: { type: Number },
    orderId: { type: Number, required: true, unique: true, ref: "Order" },
    /*
     * Every Shiprocket-issued value below is nullable and stays null until
     * Shiprocket actually issues it. A shipment row is created as soon as Ship
     * is pressed so the attempt count and last error have somewhere to live,
     * which means a row can legitimately exist with no ids at all (the create
     * call failed), or with ids but no AWB (the order exists at Shiprocket but
     * no courier is assigned yet — that is `courier/assign/awb`, Phase 3).
     *
     * These were previously `required`, which forced the old simulator to write
     * placeholders like `PENDING-42`. Nothing is invented here.
     */
    shiprocketShipmentId: { type: String, maxlength: 64, default: null },
    shiprocketOrderId: { type: String, maxlength: 64, default: null },
    awb: { type: String, maxlength: 64, default: null },
    /** Shiprocket's `courier_company_id` — the id `courier/assign/awb` accepts. */
    courierId: { type: String, maxlength: 32, default: null },
    /** Shiprocket's `courier_name`, e.g. "Delhivery Surface". */
    courier: { type: String, maxlength: 128, default: null },
    /** When a courier was actually booked. Null while awaiting an AWB. */
    awbAssignedAt: { type: Date, default: null },
    trackingUrl: { type: String, maxlength: 512, default: null },
    labelUrl: { type: String, maxlength: 512, default: null },
    invoiceUrl: { type: String, maxlength: 512, default: null },
    /** The Shiprocket manifest PDF covering this shipment, once generated. */
    manifestUrl: { type: String, maxlength: 512, default: null },
    manifestStatus: {
      type: String,
      enum: SHIPMENT_MANIFEST_STATUSES,
      required: true,
      default: "not_generated",
    },
    /** Whether a courier pickup has been booked with Shiprocket. */
    pickupStatus: {
      type: String,
      enum: PICKUP_STATUSES,
      required: true,
      default: "not_requested",
    },
    /** Kept as Shiprocket returns it — the format is theirs, not ours. */
    pickupScheduledDate: { type: String, maxlength: 64, default: null },
    pickupTokenNumber: { type: String, maxlength: 64, default: null },
    /** Last time tracking was refreshed from the courier. */
    lastTrackedAt: { type: Date, default: null },
    /** Courier's expected delivery date, verbatim from Shiprocket. */
    expectedDelivery: { type: String, maxlength: 64, default: null },
    shipmentStatus: {
      type: String,
      enum: SHIPMENT_STATUSES,
      required: true,
      default: "created",
    },
    lastError: { type: String, default: null },
    attemptCount: { type: Number, required: true, default: 0 },
    createdAt: { type: Date, required: true, default: () => new Date() },
  },
  { ...base, collection: "shipments" },
);
/**
 * Partial so uniqueness applies only to real AWBs: every shipment awaiting one
 * holds `null`, and a plain unique index would permit just one of them. Same
 * pattern as `orders_store_gid_idx`.
 */
shipmentSchema.index(
  { awb: 1 },
  {
    name: "shipments_awb_idx",
    unique: true,
    partialFilterExpression: { awb: { $type: "string" } },
  },
);

export type Shipment = {
  id: number;
  orderId: number;
  shiprocketShipmentId: string | null;
  shiprocketOrderId: string | null;
  awb: string | null;
  courierId: string | null;
  courier: string | null;
  awbAssignedAt: Date | null;
  trackingUrl: string | null;
  labelUrl: string | null;
  invoiceUrl: string | null;
  manifestUrl: string | null;
  manifestStatus: ShipmentManifestStatus;
  pickupStatus: PickupStatus;
  pickupScheduledDate: string | null;
  pickupTokenNumber: string | null;
  lastTrackedAt: Date | null;
  expectedDelivery: string | null;
  shipmentStatus: ShipmentStatus;
  lastError: string | null;
  attemptCount: number;
  createdAt: Date;
};

/* -------------------------- Shiprocket integrations ----------------------- */

/**
 * One Shiprocket account per CRM store.
 *
 * Each connected Shopify store ships from its own Shiprocket account, so the
 * credentials live here — keyed by `storeId` — rather than in environment
 * variables. An order's `storeId` is what selects the account used to ship it,
 * which makes it impossible for store A's order to be shipped on store B's
 * account.
 *
 * `email` and `passwordEnc` are both `select: false`, exactly like the Shopify
 * `accessTokenEnc`: they are absent from every query result unless a caller
 * explicitly asks for them, so they cannot reach the client by accident. The
 * password is AES-256-GCM encrypted at rest (see `api/lib/crypto.ts`);
 * `emailMasked` is the only form of the login the browser ever sees.
 */
export const shiprocketIntegrationSchema = new Schema<ShiprocketIntegrationDoc>(
  {
    _id: { type: Number },
    storeId: { type: Number, required: true, unique: true, ref: "Store" },
    email: { type: String, required: true, maxlength: 320, select: false },
    /** e.g. `ap••••@example.com` — safe to display. */
    emailMasked: { type: String, required: true, maxlength: 320 },
    passwordEnc: { type: String, required: true, select: false },
    /**
     * Nickname of a pickup address registered in *this* Shiprocket account
     * (Settings → Company → Pickup Addresses). Store A's "Ahmedabad Warehouse"
     * has no meaning in store B's account, which is exactly why it is stored
     * per integration.
     *
     * Never typed in: it is read back from the account when connecting, so the
     * saved value is always one Shiprocket accepts as `pickup_location`.
     */
    pickupLocation: { type: String, required: true, maxlength: 128 },
    /**
     * Pincode of that address, as Shiprocket reported it. Only the courier
     * serviceability lookup needs it, and Shiprocket does not always have one
     * on file — hence nullable.
     */
    pickupPincode: { type: String, maxlength: 16, default: null },
    status: {
      type: String,
      enum: SHIPROCKET_INTEGRATION_STATUSES,
      required: true,
      default: "active",
    },
    /** Last time these credentials were proven against Shiprocket's login API. */
    lastVerifiedAt: { type: Date, default: null },
    lastError: { type: String, maxlength: 500, default: null },
    createdAt: { type: Date, required: true, default: () => new Date() },
    updatedAt: { type: Date, required: true, default: () => new Date() },
  },
  { ...base, collection: "shiprocket_integrations" },
);

export type ShiprocketIntegration = {
  id: number;
  storeId: number;
  /** `select: false` — server-side only, never serialised to the client. */
  email?: string;
  emailMasked: string;
  /** `select: false` and encrypted — server-side only. */
  passwordEnc?: string;
  pickupLocation: string;
  pickupPincode: string | null;
  status: ShiprocketIntegrationStatus;
  lastVerifiedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
};

/* -------------------------------- Manifests ------------------------------- */

export const manifestSchema = new Schema<ManifestDoc>(
  {
    _id: { type: Number },
    manifestNumber: { type: String, required: true, maxlength: 32, unique: true },
    courier: { type: String, required: true, maxlength: 128 },
    status: { type: String, enum: MANIFEST_STATUSES, required: true, default: "open" },
    /**
     * The manifest PDFs Shiprocket produced when this manifest was closed.
     *
     * An array because a manifest can hold orders from several stores, and each
     * store ships on its own Shiprocket account — `manifests/generate` is
     * per-account, so a cross-store manifest yields one document per account.
     * Empty for manifests closed before the Shiprocket integration, and for
     * those whose shipments had no Shiprocket shipment id.
     */
    manifestDocuments: {
      type: [
        {
          _id: false,
          storeId: { type: Number, required: true },
          url: { type: String, required: true, maxlength: 512 },
        },
      ],
      default: [],
    },
    createdById: { type: Number, default: null, ref: "User" },
    createdAt: { type: Date, required: true, default: () => new Date() },
    closedAt: { type: Date, default: null },
  },
  { ...base, collection: "manifests" },
);

export type Manifest = {
  id: number;
  manifestNumber: string;
  courier: string;
  status: ManifestStatus;
  manifestDocuments: Array<{ storeId: number; url: string }>;
  createdById: number | null;
  createdAt: Date;
  closedAt: Date | null;
};

export const manifestItemSchema = new Schema<ManifestItemDoc>(
  {
    _id: { type: Number },
    manifestId: { type: Number, required: true, ref: "Manifest" },
    orderId: { type: Number, required: true, ref: "Order" },
    scannedAt: { type: Date, required: true, default: () => new Date() },
    scannedById: { type: Number, default: null, ref: "User" },
  },
  { ...base, collection: "manifest_items" },
);
manifestItemSchema.index({ manifestId: 1, orderId: 1 }, { name: "manifest_order_idx", unique: true });
manifestItemSchema.index({ manifestId: 1 }, { name: "manifest_items_manifest_idx" });

export type ManifestItem = {
  id: number;
  manifestId: number;
  orderId: number;
  scannedAt: Date;
  scannedById: number | null;
};

/* -------------------------------- Comments -------------------------------- */

export const commentSchema = new Schema<CommentDoc>(
  {
    _id: { type: Number },
    orderId: { type: Number, required: true, ref: "Order" },
    userId: { type: Number, required: true, ref: "User" },
    parentId: { type: Number, default: null },
    body: { type: String, required: true },
    isImportant: { type: Boolean, required: true, default: false },
    createdAt: { type: Date, required: true, default: () => new Date() },
  },
  { ...base, collection: "comments" },
);
commentSchema.index({ orderId: 1 }, { name: "comments_order_idx" });

export type Comment = {
  id: number;
  orderId: number;
  userId: number;
  parentId: number | null;
  body: string;
  isImportant: boolean;
  createdAt: Date;
};

/* ----------------------------- Activity logs ------------------------------ */

export const activityLogSchema = new Schema<ActivityLogDoc>(
  {
    _id: { type: Number },
    orderId: { type: Number, default: null, ref: "Order" },
    userId: { type: Number, default: null, ref: "User" },
    userName: { type: String, required: true, maxlength: 255 },
    userRole: { type: String, required: true, maxlength: 32 },
    storeId: { type: Number, default: null, ref: "Store" },
    module: { type: String, required: true, maxlength: 64 },
    action: { type: String, required: true, maxlength: 128 },
    prevValue: { type: String, maxlength: 255, default: null },
    newValue: { type: String, maxlength: 255, default: null },
    details: { type: String, default: null },
    createdAt: { type: Date, required: true, default: () => new Date() },
  },
  { ...base, collection: "activity_logs" },
);
activityLogSchema.index({ orderId: 1 }, { name: "logs_order_idx" });
activityLogSchema.index({ module: 1 }, { name: "logs_module_idx" });
activityLogSchema.index({ userId: 1 }, { name: "logs_user_idx" });
activityLogSchema.index({ createdAt: 1 }, { name: "logs_created_idx" });

export type ActivityLog = {
  id: number;
  orderId: number | null;
  userId: number | null;
  userName: string;
  userRole: string;
  storeId: number | null;
  module: string;
  action: string;
  prevValue: string | null;
  newValue: string | null;
  details: string | null;
  createdAt: Date;
};

/* ---------------------------- Stored document types ------------------------ */

/**
 * The stored shape of each document: the API type with `id` replaced by Mongo's
 * `_id`. Passing these to `new Schema<...>()` also keeps TypeScript from
 * inferring a document type from the schema literal, which is both slower and
 * less accurate.
 */
type Stored<T> = Omit<T, "id"> & { _id: number };

export type UserDoc = Stored<User>;
export type StoreDoc = Stored<Store>;
export type OrderDoc = Stored<Order>;
export type OrderItemDoc = Stored<OrderItem>;
export type ShipmentDoc = Stored<Shipment>;
export type ShiprocketIntegrationDoc = Stored<ShiprocketIntegration>;
export type ManifestDoc = Stored<Manifest>;
export type ManifestItemDoc = Stored<ManifestItem>;
export type CommentDoc = Stored<Comment>;
export type ActivityLogDoc = Stored<ActivityLog>;
