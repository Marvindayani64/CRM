export const inr = (n: number) =>
  "₹" + n.toLocaleString("en-IN", { maximumFractionDigits: 0 });

export const fmtDate = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";

export const fmtTime = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : "";

export const fmtDateTime = (d: Date | string | null | undefined) =>
  d ? `${fmtDate(d)} · ${fmtTime(d)}` : "—";

export const timeAgo = (d: Date | string | null | undefined) => {
  if (!d) return "—";
  const diff = Date.now() - new Date(d).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
};

export type OrderStatusKey =
  | "new" | "processing" | "shipment_created" | "fulfilled"
  | "manifested" | "scanned" | "completed" | "cancelled";

export const STATUS_META: Record<OrderStatusKey, { label: string; cls: string }> = {
  new: { label: "New", cls: "bg-blue-100 text-blue-700 border-blue-200" },
  processing: { label: "Processing", cls: "bg-amber-100 text-amber-700 border-amber-200" },
  shipment_created: { label: "Shipment Created", cls: "bg-orange-100 text-orange-700 border-orange-200" },
  fulfilled: { label: "Fulfilled", cls: "bg-violet-100 text-violet-700 border-violet-200" },
  manifested: { label: "Manifested", cls: "bg-cyan-100 text-cyan-700 border-cyan-200" },
  scanned: { label: "Scanned", cls: "bg-teal-100 text-teal-700 border-teal-200" },
  completed: { label: "Completed", cls: "bg-green-100 text-green-700 border-green-200" },
  cancelled: { label: "Cancelled", cls: "bg-red-100 text-red-700 border-red-200" },
};

export const PAYMENT_META: Record<string, { label: string; cls: string }> = {
  paid: { label: "Paid", cls: "bg-green-100 text-green-700 border-green-200" },
  pending: { label: "Pending", cls: "bg-amber-100 text-amber-700 border-amber-200" },
  cod: { label: "COD", cls: "bg-sky-100 text-sky-700 border-sky-200" },
};

export const SHIPMENT_STATUS_LABEL: Record<string, string> = {
  created: "Created",
  pickup_scheduled: "Pickup Scheduled",
  in_transit: "In Transit",
  out_for_delivery: "Out for Delivery",
  delivered: "Delivered",
};

/** Manifest/scan sub-status derived from the main order status. */
export function manifestScanStatus(status: OrderStatusKey) {
  switch (status) {
    case "fulfilled":
      return { manifest: "Pending", scan: "Pending" };
    case "manifested":
    case "scanned":
      return { manifest: "Manifested", scan: "Scanned" };
    case "completed":
      return { manifest: "Completed", scan: "Scanned" };
    default:
      return { manifest: "—", scan: "—" };
  }
}
