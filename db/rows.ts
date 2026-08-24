import type {
  ActivityLog,
  Comment,
  Manifest,
  ManifestItem,
  Order,
  OrderItem,
  Shipment,
  Store,
  User,
} from "./schema";

/**
 * Shapes the routers hand back to tRPC.
 *
 * A Mongo document only carries its own fields; the related documents come from
 * `.populate()`. These types spell out which relations each query pulls in, so
 * the inferred `AppRouter` type — and therefore the React components — see
 * `order.store`, `order.items`, `order.shipment` exactly as they did when
 * Drizzle's `with: { ... }` produced them.
 */

/** The trimmed user shape used wherever an avatar is rendered. */
export type UserRef = Pick<User, "id" | "name" | "avatarColor" | "role">;

/** An order with the relations the orders table and drawer always request. */
export type OrderRow = Order & {
  /**
   * Total Shopify orders this customer has placed at this store. `null` when
   * the order carries no Shopify customer id, so it cannot be attributed.
   */
  customerOrderCount?: number | null;
  store: Store;
  assignedTo: UserRef | null;
  items: OrderItem[];
  shipment: Shipment | null;
};

export type CommentRow = Comment & { user: UserRef };

/** A single order plus its discussion and audit trail. */
export type OrderDetail = OrderRow & {
  comments: CommentRow[];
  logs: ActivityLog[];
  assignedBy: Pick<User, "id" | "name"> | null;
};

/** Activity log rows are listed with just enough of their order/store to link. */
export type ActivityLogRow = ActivityLog & {
  store: Pick<Store, "id" | "name"> | null;
  order: Pick<Order, "id" | "orderNumber"> | null;
};

export type ManifestItemRow = ManifestItem & {
  order: Order & {
    store: Store;
    items: OrderItem[];
    shipment: Shipment | null;
    assignedTo: Pick<User, "id" | "name" | "avatarColor"> | null;
  };
};

/** A manifest with its scanned orders and the scan-progress counters. */
export type ManifestDetail = Manifest & {
  items: ManifestItemRow[];
  scanned: number;
  pending: number;
  total: number;
  progress: number;
};

export type ManifestSummary = Manifest & {
  scanned: number;
  pending: number;
  total: number;
  progress: number;
};

/** The team directory: every active user, trimmed to what pickers render. */
export type DirectoryRow = Pick<User, "id" | "name" | "role" | "status" | "avatarColor">;

/**
 * A store as the client may see it. `accessTokenEnc` is stripped at the type
 * level so a router cannot accidentally return the encrypted Shopify token —
 * the runtime guarantee is `select: false` on the schema field.
 */
export type PublicStore = Omit<Store, "accessTokenEnc">;

/** A store row decorated with its aggregate order counters. */
export type StoreRow = PublicStore & {
  totalOrders: number;
  todayOrders: number;
  revenue: number;
  activeOrders: number;
};
