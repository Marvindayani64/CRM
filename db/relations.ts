import {
  activityLogSchema,
  commentSchema,
  manifestItemSchema,
  manifestSchema,
  orderItemSchema,
  orderSchema,
  shipmentSchema,
  storeSchema,
} from "./schema";

/**
 * Relations, expressed as Mongoose *populated virtuals*.
 *
 * These are the direct equivalent of the Drizzle `relations()` definitions this
 * file used to hold: each virtual joins on the numeric foreign-key field and
 * surfaces the related document(s) under the same property name the routers and
 * the React frontend already expect (`store`, `items`, `shipment`, `comments`,
 * `logs`, `assignedTo`, ...).
 *
 * Because the join key is the document `_id` (a Number), populate needs no
 * extra indexes beyond the foreign-key indexes declared in `schema.ts`.
 *
 * Must run before the models are compiled — `db/models.ts` calls this.
 */

let attached = false;

export function attachRelations(): void {
  if (attached) return;
  attached = true;

  /* --------------------------------- Stores -------------------------------- */

  storeSchema.virtual("orders", {
    ref: "Order",
    localField: "_id",
    foreignField: "storeId",
  });

  /**
   * The store's Shiprocket account. Populating this never exposes credentials:
   * `email` and `passwordEnc` are `select: false` on the integration schema.
   */
  storeSchema.virtual("shiprocket", {
    ref: "ShiprocketIntegration",
    localField: "_id",
    foreignField: "storeId",
    justOne: true,
  });

  /* --------------------------------- Orders -------------------------------- */

  orderSchema.virtual("store", {
    ref: "Store",
    localField: "storeId",
    foreignField: "_id",
    justOne: true,
  });

  orderSchema.virtual("assignedTo", {
    ref: "User",
    localField: "assignedToId",
    foreignField: "_id",
    justOne: true,
  });

  orderSchema.virtual("items", {
    ref: "OrderItem",
    localField: "_id",
    foreignField: "orderId",
  });

  orderSchema.virtual("shipment", {
    ref: "Shipment",
    localField: "_id",
    foreignField: "orderId",
    justOne: true,
  });

  orderSchema.virtual("comments", {
    ref: "Comment",
    localField: "_id",
    foreignField: "orderId",
  });

  orderSchema.virtual("logs", {
    ref: "ActivityLog",
    localField: "_id",
    foreignField: "orderId",
  });

  /* ------------------------------- Order items ----------------------------- */

  orderItemSchema.virtual("order", {
    ref: "Order",
    localField: "orderId",
    foreignField: "_id",
    justOne: true,
  });

  /* -------------------------------- Shipments ------------------------------ */

  shipmentSchema.virtual("order", {
    ref: "Order",
    localField: "orderId",
    foreignField: "_id",
    justOne: true,
  });

  /* -------------------------------- Manifests ------------------------------ */

  manifestSchema.virtual("items", {
    ref: "ManifestItem",
    localField: "_id",
    foreignField: "manifestId",
  });

  manifestItemSchema.virtual("manifest", {
    ref: "Manifest",
    localField: "manifestId",
    foreignField: "_id",
    justOne: true,
  });

  manifestItemSchema.virtual("order", {
    ref: "Order",
    localField: "orderId",
    foreignField: "_id",
    justOne: true,
  });

  /* -------------------------------- Comments ------------------------------- */

  commentSchema.virtual("order", {
    ref: "Order",
    localField: "orderId",
    foreignField: "_id",
    justOne: true,
  });

  commentSchema.virtual("user", {
    ref: "User",
    localField: "userId",
    foreignField: "_id",
    justOne: true,
  });

  /* ----------------------------- Activity logs ----------------------------- */

  activityLogSchema.virtual("order", {
    ref: "Order",
    localField: "orderId",
    foreignField: "_id",
    justOne: true,
  });

  activityLogSchema.virtual("store", {
    ref: "Store",
    localField: "storeId",
    foreignField: "_id",
    justOne: true,
  });

  activityLogSchema.virtual("user", {
    ref: "User",
    localField: "userId",
    foreignField: "_id",
    justOne: true,
  });
}
