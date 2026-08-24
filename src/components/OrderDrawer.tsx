import { useState } from "react";
import {
  Sheet, SheetContent, SheetHeader, SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Truck, Loader2, Pin, Reply, AlertTriangle, Ban, Repeat,
  MapPin, CreditCard, Package, Activity, MessageSquare, CheckCircle2, RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/providers/trpc";
import { useAuth } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { fmtDateTime, fmtTime, fmtDate, inr, STATUS_META, SHIPMENT_STATUS_LABEL, type OrderStatusKey } from "@/lib/format";
import { StatusBadge, PaymentBadge, StoreChip, MiniBadge } from "@/components/Shared";
import { Avatar } from "@/components/Layout";
import { CourierPicker } from "@/components/CourierPicker";
import { ShipmentDocuments } from "@/components/ShipmentDocuments";
import { cn } from "@/lib/utils";

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">{label}</p>
      <p className="mt-0.5 text-[13px] font-medium text-slate-800">{value ?? "—"}</p>
    </div>
  );
}

export default function OrderDrawer({
  orderId,
  onClose,
}: {
  orderId: number | null;
  onClose: () => void;
}) {
  const { user } = useAuth();
  const utils = trpc.useUtils();
  const [comment, setComment] = useState("");
  const [important, setImportant] = useState(false);
  const [replyTo, setReplyTo] = useState<number | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  /** Undefined means "let Shiprocket choose" — see CourierPicker. */
  const [courierId, setCourierId] = useState<string | undefined>(undefined);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelNote, setCancelNote] = useState("");

  const detail = trpc.orders.byId.useQuery(
    { id: orderId! },
    { enabled: orderId !== null },
  );

  const invalidate = () => {
    utils.orders.invalidate();
    utils.dashboard.invalidate();
    utils.manifests.invalidate();
    utils.stores.invalidate();
  };

  const ship = trpc.orders.ship.useMutation({
    onSuccess: (r) => {
      // An AWB means a courier is booked; without one the order was created at
      // Shiprocket but nothing is moving yet.
      if (r.awb) {
        toast.success(
          r.alreadyShipped ? `Already shipped — AWB ${r.awb}` : `Shipped — AWB ${r.awb}`,
          { description: r.courier ?? undefined },
        );
      } else {
        toast.warning(`Sent to Shiprocket — order ${r.shiprocketOrderId}`, {
          description: "No AWB assigned yet. Press Ship again to retry.",
        });
      }
      invalidate();
    },
    onError: (e) => {
      toast.error(e.message, { description: "Order kept in current state — you can retry." });
      invalidate();
    },
  });
  /**
   * Cancelling is irreversible and the reason is written to the order and the
   * audit trail, so it must be chosen deliberately — no pre-filled default.
   * "Other" requires the operator to type what actually happened.
   */
  const CANCEL_REASONS = [
    "Customer requested cancellation",
    "Payment failed",
    "Out of stock — size unavailable",
    "Duplicate order",
    "Address not serviceable",
    "Fraud / suspicious order",
  ];
  // `cancelNote` is what gets submitted — the dropdown is only a shortcut that
  // prefills it, so the operator can always edit or write their own wording.
  const effectiveCancelReason = cancelNote.trim();
  const cancelReasonValid =
    effectiveCancelReason.length >= 3 && effectiveCancelReason.length <= 255;

  const resetCancelForm = () => {
    setCancelReason("");
    setCancelNote("");
  };

  const cancel = trpc.orders.cancel.useMutation({
    onSuccess: () => {
      toast.success("Order cancelled");
      setCancelOpen(false);
      resetCancelForm();
      invalidate();
    },
    onError: (e) => toast.error("Could not cancel this order", { description: e.message }),
  });
  const addComment = trpc.comments.add.useMutation({
    onSuccess: () => {
      setComment(""); setImportant(false); setReplyTo(null);
      detail.refetch();
      utils.logs.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });
  const toggleImportant = trpc.comments.toggleImportant.useMutation({
    onSuccess: () => detail.refetch(),
  });

  const o = detail.data;
  const detailStoreId = o?.storeId;
  const detailCustomerId = o?.shopifyCustomerId ?? null;

  /**
   * Every Shopify order this customer has placed at this store. Enabled only
   * when the order carries a Shopify customer id — that id is the only safe way
   * to group a person's orders.
   */
  const history = trpc.recurring.byCustomer.useQuery(
    {
      storeId: detailStoreId ?? 0,
      shopifyCustomerId: detailCustomerId ?? "",
    },
    { enabled: detailStoreId !== undefined && !!detailCustomerId },
  );

  const shippable = o && ["new", "processing", "shipment_created"].includes(o.status);
  /** Labels, invoices and tracking are shipping actions, same permission. */
  const canShip = Boolean(user && can(user.role, "shipOrders"));
  // Mirrors the server-side gate in orders.ship — the button is disabled for the
  // same reason the API would refuse.
  const missingShipping = o
    ? (
        [
          ["customerName", "customer name"],
          ["customerPhone", "phone number"],
          ["address1", "address"],
          ["city", "city"],
          ["state", "state"],
          ["pincode", "pincode"],
        ] as const
      )
        .filter(([key]) => !String(o[key] ?? "").trim())
        .map(([, label]) => label)
    : [];
  const topComments = o?.comments.filter((c) => !c.parentId) ?? [];
  const replies = (id: number) => o?.comments.filter((c) => c.parentId === id) ?? [];

  return (
    <Sheet open={orderId !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-2xl">
        {detail.isLoading && (
          <div className="flex h-64 items-center justify-center">
            <Loader2 className="h-7 w-7 animate-spin text-indigo-600" />
          </div>
        )}
        {o && (
          <div className="space-y-6 pb-10">
            <SheetHeader className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <SheetTitle className="text-lg">{o.orderNumber}</SheetTitle>
                <PaymentBadge status={o.paymentStatus} />
              </div>
              <div className="flex items-center gap-3 text-xs text-slate-500">
                <StoreChip name={o.store.name} color={o.store.logoColor} />
                <span>·</span>
                <span>Shopify #{o.shopifyOrderId}</span>
                <span>·</span>
                <span>{fmtDateTime(o.orderDate)}</span>
              </div>
              {/* Primary actions */}
              <div className="flex flex-wrap gap-2 pt-1">
                {shippable && user && can(user.role, "shipOrders") && (
                  <Button
                    size="sm"
                    className="bg-indigo-600 hover:bg-indigo-700"
                    disabled={ship.isPending || missingShipping.length > 0}
                    title={
                      missingShipping.length
                        ? `Missing ${missingShipping.join(", ")}`
                        : undefined
                    }
                    onClick={() => ship.mutate({ orderId: o.id, courierId })}
                  >
                    {ship.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Truck className="mr-1.5 h-4 w-4" />}
                    {o.shipment?.lastError ? "Retry Ship Order" : "Ship Order"}
                  </Button>
                )}
                {/* Optional — left alone, Shiprocket picks the courier. */}
                {shippable && user && can(user.role, "shipOrders") && missingShipping.length === 0 && (
                  <CourierPicker
                    orderId={o.id}
                    value={courierId}
                    onChange={setCourierId}
                    disabled={ship.isPending}
                  />
                )}
                {user && can(user.role, "cancelOrders") && !["cancelled", "manifested", "scanned", "completed"].includes(o.status) && (
                  <Button size="sm" variant="outline" className="text-red-600" onClick={() => setCancelOpen(true)}>
                    <Ban className="mr-1.5 h-4 w-4" /> Cancel Order
                  </Button>
                )}
              </div>
              {missingShipping.length > 0 && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <p className="font-semibold">Shipping details incomplete</p>
                    <p>
                      Shopify did not provide: {missingShipping.join(", ")}. This order cannot be
                      shipped until the details are added in Shopify and the store is synced again.
                    </p>
                  </div>
                </div>
              )}
              {o.shipment?.lastError && (
                <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <p className="font-semibold">Shiprocket API failed (attempt {o.shipment.attemptCount})</p>
                    <p>{o.shipment.lastError}</p>
                  </div>
                </div>
              )}
            </SheetHeader>

            {/* Shipment */}
            {o.shipment?.id && o.shipment.shiprocketOrderId && (
              <section className="rounded-xl border border-slate-200 p-4">
                <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold">
                  <Truck className="h-4 w-4 text-indigo-600" /> Shipment
                  {o.status === "fulfilled" && <MiniBadge tone="ok" label="Shopify fulfillment complete" />}
                </h3>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <Field label="Shiprocket Order ID" value={o.shipment.shiprocketOrderId} />
                  <Field label="Shiprocket Shipment ID" value={o.shipment.shiprocketShipmentId} />
                  {/* Both stay blank until an AWB is assigned — never faked. */}
                  <Field
                    label="AWB"
                    value={<span className="font-mono">{o.shipment.awb ?? "Awaiting AWB"}</span>}
                  />
                  <Field label="Courier" value={o.shipment.courier ?? "Not assigned"} />
                  <Field label="Shipment Status" value={SHIPMENT_STATUS_LABEL[o.shipment.shipmentStatus]} />
                  <Field
                    label="Pickup"
                    value={
                      o.shipment.pickupStatus === "scheduled"
                        ? o.shipment.pickupScheduledDate ?? "Scheduled"
                        : "Not requested"
                    }
                  />
                  <Field label="Expected delivery" value={o.shipment.expectedDelivery ?? "—"} />
                  <Field label="Fulfilled At" value={fmtDateTime(o.fulfilledAt)} />
                </div>

                {o.shipment.pickupTokenNumber && (
                  <p className="mt-2 text-[11px] text-slate-400">
                    Pickup reference {o.shipment.pickupTokenNumber}
                  </p>
                )}

                <ShipmentDocuments shipment={o.shipment} orderId={o.id} canAct={canShip} />
              </section>
            )}

            {/* Customer + Shipping + Order */}
            <section className="grid gap-4 sm:grid-cols-3">
              <div className="rounded-xl border border-slate-200 p-4">
                <h3 className="mb-3 text-sm font-semibold">Customer</h3>
                <div className="space-y-2.5">
                  <Field label="Name" value={o.customerName} />
                  <Field label="Phone" value={o.customerPhone} />
                  <Field label="Email" value={<span className="break-all">{o.customerEmail}</span>} />
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 p-4">
                <h3 className="mb-3 flex items-center gap-1.5 text-sm font-semibold"><MapPin className="h-3.5 w-3.5" /> Shipping</h3>
                <p className="text-[13px] leading-relaxed text-slate-700">
                  {o.address1}{o.address2 ? `, ${o.address2}` : ""}<br />
                  {o.city}, {o.state} — {o.pincode}<br />
                  {o.country}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 p-4">
                <h3 className="mb-3 flex items-center gap-1.5 text-sm font-semibold"><CreditCard className="h-3.5 w-3.5" /> Order</h3>
                <div className="space-y-2.5">
                  <Field label="Payment Method" value={o.paymentMethod.toUpperCase()} />
                  <Field label="Payment Status" value={<PaymentBadge status={o.paymentStatus} />} />
                  <Field label="Total" value={<span className="text-base font-bold">{inr(o.totalAmount)}</span>} />
                </div>
              </div>
            </section>

            {/* Products */}
            <section className="rounded-xl border border-slate-200 p-4">
              <h3 className="mb-3 flex items-center gap-1.5 text-sm font-semibold"><Package className="h-4 w-4 text-indigo-600" /> Products</h3>
              <div className="space-y-3">
                {o.items.map((it) => (
                  <div key={it.id} className="flex items-center gap-3">
                    <img src={it.imageUrl ?? ""} alt="" className="h-14 w-14 rounded-lg border border-slate-200 object-cover" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-semibold">{it.productName}</p>
                      <p className="font-mono text-[11px] text-slate-500">{it.sku}</p>
                      <p className="text-[11px] text-slate-500">{it.color} · Size {it.size}</p>
                    </div>
                    <div className="text-right text-[13px]">
                      <p className="font-semibold">{inr(it.price)} × {it.quantity}</p>
                      <p className="text-[11px] text-slate-500">{inr(it.price * it.quantity)}</p>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* Comments */}
            <section className="rounded-xl border border-slate-200 p-4">
              <h3 className="mb-3 flex items-center gap-1.5 text-sm font-semibold">
                <MessageSquare className="h-4 w-4 text-indigo-600" /> Internal Comments
                <span className="text-[10px] font-normal text-slate-400">(never sent to customer or Shopify)</span>
              </h3>
              <div className="space-y-3">
                {topComments.length === 0 && <p className="text-[13px] text-slate-400">No comments yet.</p>}
                {topComments.map((c) => (
                  <div key={c.id} className={cn("rounded-lg border p-3", c.isImportant ? "border-amber-300 bg-amber-50" : "border-slate-200")}>
                    <div className="flex items-center gap-2">
                      <Avatar name={c.user.name} color={c.user.avatarColor} size="h-6 w-6 text-[10px]" />
                      <span className="text-xs font-semibold">{c.user.name}</span>
                      <span className="text-[11px] text-slate-400">{fmtDate(c.createdAt)} · {fmtTime(c.createdAt)}</span>
                      {c.isImportant && <Pin className="h-3.5 w-3.5 text-amber-500" />}
                      <span className="ml-auto flex gap-1">
                        {user && can(user.role, "comment") && (
                          <>
                            <button className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title="Reply"
                              onClick={() => setReplyTo(replyTo === c.id ? null : c.id)}>
                              <Reply className="h-3.5 w-3.5" />
                            </button>
                            <button className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-amber-600" title="Pin important"
                              onClick={() => toggleImportant.mutate({ id: c.id })}>
                              <Pin className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                      </span>
                    </div>
                    <p className="mt-1.5 pl-8 text-[13px] text-slate-700">{c.body}</p>
                    {replies(c.id).map((r) => (
                      <div key={r.id} className="ml-8 mt-2 rounded-md border-l-2 border-slate-200 bg-slate-50 p-2">
                        <div className="flex items-center gap-2">
                          <Avatar name={r.user.name} color={r.user.avatarColor} size="h-5 w-5 text-[9px]" />
                          <span className="text-[11px] font-semibold">{r.user.name}</span>
                          <span className="text-[10px] text-slate-400">{fmtDate(r.createdAt)} · {fmtTime(r.createdAt)}</span>
                        </div>
                        <p className="mt-1 pl-7 text-xs text-slate-700">{r.body}</p>
                      </div>
                    ))}
                    {replyTo === c.id && (
                      <div className="ml-8 mt-2 flex gap-2">
                        <Textarea
                          autoFocus rows={2} placeholder={`Reply to ${c.user.name}…`}
                          className="text-xs"
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.shiftKey) {
                              e.preventDefault();
                              const v = (e.target as HTMLTextAreaElement).value.trim();
                              if (v) addComment.mutate({ orderId: o.id, body: v, parentId: c.id, isImportant: false });
                            }
                          }}
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>
              {user && can(user.role, "comment") && (
                <div className="mt-3 space-y-2">
                  <Textarea
                    rows={2}
                    placeholder="Add an internal note… (Enter to send)"
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        if (comment.trim()) addComment.mutate({ orderId: o.id, body: comment.trim(), isImportant: important });
                      }
                    }}
                    className="text-[13px]"
                  />
                  <div className="flex items-center justify-between">
                    <label className="flex items-center gap-1.5 text-xs text-slate-500">
                      <input type="checkbox" checked={important} onChange={(e) => setImportant(e.target.checked)} className="accent-amber-500" />
                      Mark important
                    </label>
                    <Button size="sm" variant="outline" disabled={!comment.trim() || addComment.isPending}
                      onClick={() => addComment.mutate({ orderId: o.id, body: comment.trim(), isImportant: important })}>
                      Add Comment
                    </Button>
                  </div>
                </div>
              )}
            </section>

            {/* Customer's other Shopify orders */}
            {detailCustomerId && (history.data?.orders.length ?? 0) > 1 && (
              <section className="rounded-xl border border-slate-200 p-4">
                <h3 className="mb-1 flex items-center gap-1.5 text-sm font-semibold">
                  <Repeat className="h-4 w-4 text-emerald-600" /> Recurring customer
                </h3>
                <p className="mb-3 text-[11px] text-slate-500">
                  {history.data!.customer.customerName || "This customer"} has placed{" "}
                  <strong>{history.data!.customer.totalOrders}</strong> Shopify orders at{" "}
                  {history.data!.customer.storeName} worth{" "}
                  <strong>{inr(history.data!.customer.totalOrderValue)}</strong> ·{" "}
                  {fmtDate(history.data!.customer.firstOrderDate)} –{" "}
                  {fmtDate(history.data!.customer.lastOrderDate)}
                </p>
                <div className="space-y-1.5">
                  {history.data!.orders.map((h) => (
                    <div
                      key={h.id}
                      className={cn(
                        "flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[12px]",
                        h.id === o.id ? "border-indigo-200 bg-indigo-50" : "border-slate-200",
                      )}
                    >
                      <span className="flex items-center gap-2">
                        <span className="font-mono font-semibold">{h.orderNumber}</span>
                        {h.id === o.id && (
                          <span className="text-[10px] font-semibold uppercase text-indigo-600">
                            this order
                          </span>
                        )}
                        <span className="text-slate-400">{fmtDate(h.orderDate)}</span>
                      </span>
                      <span className="flex items-center gap-2">
                        <span className="text-slate-500">
                          {h.items.reduce((n, it) => n + it.quantity, 0)} item(s)
                        </span>
                        <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] uppercase text-slate-600">
                          {h.fulfillmentStatus.replace(/_/g, " ")}
                        </span>
                        <span className="font-semibold">{inr(h.totalAmount)}</span>
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Activity log */}
            <section className="rounded-xl border border-slate-200 p-4">
              <h3 className="mb-3 flex items-center gap-1.5 text-sm font-semibold"><Activity className="h-4 w-4 text-indigo-600" /> Order Activity</h3>
              <ol className="relative space-y-3 border-l border-slate-200 pl-4">
                {o.logs.map((l) => (
                  <li key={l.id} className="relative">
                    <span className={cn("absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full border-2 border-white",
                      l.module === "shipping" ? "bg-indigo-500" : l.module === "manifest" ? "bg-cyan-500" : l.module === "comments" ? "bg-amber-500" : "bg-slate-400")} />
                    <p className="text-[11px] text-slate-400">
                      {fmtTime(l.createdAt)} · {fmtDate(l.createdAt)} | <span className="font-semibold text-slate-600">{l.userName}</span> | {l.userRole}
                    </p>
                    <p className="text-[13px] font-medium text-slate-800">{l.action}</p>
                    {(l.prevValue || l.newValue) && (
                      <p className="text-[11px] text-slate-500">{l.prevValue ?? "—"} → {l.newValue ?? "—"}</p>
                    )}
                    {l.details && <p className="text-[11px] text-slate-500">{l.details}</p>}
                  </li>
                ))}
              </ol>
            </section>

            {/* Status journey */}
            <section className="rounded-xl border border-slate-200 p-4">
              <h3 className="mb-3 text-sm font-semibold">Order Journey</h3>
              <div className="flex flex-wrap items-center gap-1.5">
                {(["new", "processing", "shipment_created", "fulfilled", "manifested", "completed"] as OrderStatusKey[]).map((s, i, arr) => {
                  const orderIdx = o.status === "cancelled" ? -1 : arr.indexOf(o.status as never);
                  const reached = orderIdx >= i;
                  return (
                    <span key={s} className="flex items-center gap-1.5">
                      <span className={cn("flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold",
                        reached ? STATUS_META[s].cls : "border-slate-200 bg-slate-50 text-slate-400")}>
                        {reached && <CheckCircle2 className="h-3 w-3" />}
                        {STATUS_META[s].label}
                      </span>
                      {i < arr.length - 1 && <span className="text-slate-300">→</span>}
                    </span>
                  );
                })}
                {o.status === "cancelled" && <StatusBadge status="cancelled" />}
              </div>
            </section>
          </div>
        )}

        {/* Cancel dialog */}
        <AlertDialog
          open={cancelOpen}
          onOpenChange={(open) => { setCancelOpen(open); if (!open) resetCancelForm(); }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Cancel order {o?.orderNumber}?</AlertDialogTitle>
              <AlertDialogDescription>
                The order will move to Cancelled Orders and leave the active fulfillment workflow.
                This cannot be undone. It is cancelled in the CRM only — the order stays open in
                Shopify until you cancel it there too.
                {o?.paymentStatus === "paid" && " The refund will be marked as pending."}
              </AlertDialogDescription>
            </AlertDialogHeader>

            <div className="space-y-2">
              <Label htmlFor="cancel-reason" className="text-[13px] font-medium">
                Reason for cancellation <span className="text-red-600">*</span>
              </Label>

              <Select
                value={cancelReason}
                onValueChange={(v) => { setCancelReason(v); setCancelNote(v); }}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue placeholder="Pick a common reason (optional)" />
                </SelectTrigger>
                <SelectContent>
                  {CANCEL_REASONS.map((r) => (
                    <SelectItem key={r} value={r}>{r}</SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Textarea
                id="cancel-reason"
                autoFocus
                value={cancelNote}
                onChange={(e) => setCancelNote(e.target.value.slice(0, 255))}
                placeholder="Write the reason for cancelling this order…"
                className="min-h-24 text-[13px]"
              />

              <div className="flex items-center justify-between text-[11px]">
                <span className={cancelNote.trim().length > 0 && !cancelReasonValid ? "text-red-600" : "text-slate-500"}>
                  {cancelNote.trim().length > 0 && !cancelReasonValid
                    ? "Give at least 3 characters."
                    : "Recorded on the order and in the activity log."}
                </span>
                <span className={cancelNote.length > 240 ? "text-amber-600" : "text-slate-400"}>
                  {cancelNote.length}/255
                </span>
              </div>
            </div>

            <AlertDialogFooter>
              <AlertDialogCancel>Keep Order</AlertDialogCancel>
              <AlertDialogAction
                className="bg-red-600 hover:bg-red-700"
                disabled={cancel.isPending || !cancelReasonValid}
                onClick={(e) => {
                  // Guard the Radix action, which would otherwise close the
                  // dialog even when the reason is not valid.
                  if (!o || !cancelReasonValid) { e.preventDefault(); return; }
                  cancel.mutate({ orderId: o.id, reason: effectiveCancelReason });
                }}
              >
                {cancel.isPending ? <RefreshCw className="mr-1.5 h-4 w-4 animate-spin" /> : null}
                Cancel Order
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SheetContent>
    </Sheet>
  );
}
