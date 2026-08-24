import mongoose, { type Model, type Schema } from "mongoose";
import { nextIds } from "./counters";
import { attachRelations } from "./relations";
import type {
  ActivityLogDoc,
  CommentDoc,
  ManifestDoc,
  ManifestItemDoc,
  OrderDoc,
  OrderItemDoc,
  ShipmentDoc,
  ShiprocketIntegrationDoc,
  StoreDoc,
  UserDoc,
} from "./schema";
import {
  activityLogSchema,
  commentSchema,
  manifestItemSchema,
  manifestSchema,
  orderItemSchema,
  orderSchema,
  shipmentSchema,
  shiprocketIntegrationSchema,
  storeSchema,
  userSchema,
} from "./schema";

/**
 * Compiled Mongoose models.
 *
 * Relations (populated virtuals) are attached before compilation, and every
 * schema gets an auto-increment `_id` hook so callers can insert documents
 * without thinking about id allocation — the same ergonomics MySQL's
 * `AUTO_INCREMENT` gave us.
 */

attachRelations();

/** The slice of a document the id hooks touch. */
type Identifiable = { _id?: number | null; isNew?: boolean };

/** Give a schema MySQL-style auto-increment ids drawn from `counters`. */
function autoIncrement(schema: Schema, counterName: string) {
  // Covers `new Model(...).save()` and `Model.create(...)`.
  schema.pre("save", async function assignId(this: Identifiable) {
    if (this.isNew && (this._id === undefined || this._id === null)) {
      const [id] = await nextIds(counterName, 1);
      this._id = id;
    }
  });

  // `insertMany` bypasses save hooks, so ids are allocated in one batch here.
  // An async pre-hook is called as `(docs)`; a callback-style one as
  // `(next, docs)`. Pick whichever argument is the document array so the hook
  // keeps working across Mongoose versions.
  schema.pre("insertMany", async function assignIds(...args: unknown[]) {
    const docs = args.find((a) => Array.isArray(a)) as Identifiable[] | undefined;
    if (!docs) return;
    const needing = docs.filter((d) => d && (d._id === undefined || d._id === null));
    if (!needing.length) return;
    const ids = await nextIds(counterName, needing.length);
    needing.forEach((d, i) => {
      d._id = ids[i];
    });
  });
}

/** Reuse an already-compiled model on HMR reloads instead of throwing. */
function model<T>(name: string, schema: Schema<T>, counterName: string): Model<T> {
  const existing = mongoose.models[name] as Model<T> | undefined;
  if (existing) return existing;
  autoIncrement(schema as unknown as Schema, counterName);
  return mongoose.model<T>(name, schema);
}

/**
 * A lean document plus whatever populated virtuals the query asked for. Use it
 * to read `order.store`, `manifest.items`, ... off a `.populate().lean()`
 * result, which Mongoose types only as the bare stored document.
 */
export type WithRelations<T> = T & Record<string, unknown>;

export const Users = model<UserDoc>("User", userSchema, "users");
export const Stores = model<StoreDoc>("Store", storeSchema, "stores");
export const Orders = model<OrderDoc>("Order", orderSchema, "orders");
export const OrderItems = model<OrderItemDoc>("OrderItem", orderItemSchema, "order_items");
export const Shipments = model<ShipmentDoc>("Shipment", shipmentSchema, "shipments");
export const ShiprocketIntegrations = model<ShiprocketIntegrationDoc>(
  "ShiprocketIntegration",
  shiprocketIntegrationSchema,
  "shiprocket_integrations",
);
export const Manifests = model<ManifestDoc>("Manifest", manifestSchema, "manifests");
export const ManifestItems = model<ManifestItemDoc>("ManifestItem", manifestItemSchema, "manifest_items");
export const Comments = model<CommentDoc>("Comment", commentSchema, "comments");
export const ActivityLogs = model<ActivityLogDoc>("ActivityLog", activityLogSchema, "activity_logs");

/* --------------------------------- Orders --------------------------------- */

/**
 * Update one order, refreshing `updatedAt` in the same write. MySQL did this
 * automatically via `ON UPDATE CURRENT_TIMESTAMP`; every order mutation must go
 * through here (or `updateOrders`) to keep that behaviour.
 */
export function updateOrder(id: number, set: Record<string, unknown>) {
  return Orders.updateOne({ _id: id }, { $set: { ...set, updatedAt: new Date() } });
}

/** Same as `updateOrder`, for a set of order ids. */
export function updateOrders(ids: number[], set: Record<string, unknown>) {
  return Orders.updateMany({ _id: { $in: ids } }, { $set: { ...set, updatedAt: new Date() } });
}

/* ------------------------------ Serialisation ----------------------------- */

/**
 * Rewrite Mongo's `_id` to the `id` the API contracts expose, recursively and
 * through populated relations. `.lean()` gives us plain objects but keeps the
 * `_id` key, and the frontend has always been handed `id`.
 */
export function toApi<T = unknown>(input: unknown): T {
  if (input === null || input === undefined) return input as T;
  if (Array.isArray(input)) return input.map((v) => toApi(v)) as unknown as T;
  if (input instanceof Date || input instanceof mongoose.Types.ObjectId) return input as T;
  if (typeof input !== "object") return input as T;

  const source = input as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if ("_id" in source) out.id = source._id;
  for (const [key, value] of Object.entries(source)) {
    if (key === "_id" || key === "__v") continue;
    out[key] = toApi(value);
  }
  return out as T;
}

