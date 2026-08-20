import { useMemo, useState } from "react";
import { Search, Truck, UserPlus, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/providers/trpc";
import { useAuth } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { fmtDate, inr, manifestScanStatus, type OrderStatusKey } from "@/lib/format";
import { StatusBadge, PaymentBadge, StoreChip, MiniBadge } from "@/components/Shared";
import { Avatar } from "@/components/Layout";
import OrderDrawer from "@/components/OrderDrawer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";

export type Scope = "new" | "fulfilled" | "cancelled";

const STATUS_OPTIONS: OrderStatusKey[] = [
  "new", "processing", "shipment_created", "fulfilled", "manifested", "scanned", "completed", "cancelled",
];

export default function OrdersTable({ scope }: { scope: Scope }) {
  const { user } = useAuth();
  const utils = trpc.useUtils();
  const [storeId, setStoreId] = useState<number | undefined>();
  const [search, setSearch] = useState("");
  const [payment, setPayment] = useState<string>("all");
  const [status, setStatus] = useState<string>("all");
  const [assigned, setAssigned] = useState<string>("all");
  const [courier, setCourier] = useState<string>("all");
  const [sort, setSort] = useState<string>("date_desc");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [drawerId, setDrawerId] = useState<number | null>(null);

  const stores = trpc.stores.list.useQuery();
  const directory = trpc.users.directory.useQuery();
  const couriers = trpc.manifests.couriers.useQuery();

  const input = useMemo(() => ({
    scope,
    storeId,
    search: search || undefined,
    paymentStatus: payment === "all" ? undefined : (payment as "paid" | "pending" | "cod"),
    status: status === "all" ? undefined : (status as OrderStatusKey),
    assignedToId: assigned === "all" || assigned === "unassigned" ? undefined : Number(assigned),
    unassigned: assigned === "unassigned" ? true : undefined,
    courier: courier === "all" ? undefined : courier,
    from: from ? new Date(from + "T00:00:00") : undefined,
    to: to ? new Date(to + "T23:59:59") : undefined,
    sort: sort as "date_desc" | "date_asc" | "amount_desc" | "amount_asc",
    page,
    pageSize,
  }), [scope, storeId, search, payment, status, assigned, courier, from, to, sort, page, pageSize]);

  const list = trpc.orders.list.useQuery(input);
  const rows = list.data?.rows ?? [];
  const total = list.data?.total ?? 0;
  const totalPages = list.data?.totalPages ?? 1;
  const currentPage = list.data?.page ?? page;
  const firstRow = total === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const lastRow = Math.min(currentPage * pageSize, total);

  /**
   * Any filter change can shrink the result set, so go back to page 1 —
   * otherwise the table can land on a page that no longer exists. Selection is
   * per-page, so it is cleared alongside.
   */
  const resetPaging = () => { setPage(1); setSelected(new Set()); };
  /** Wrap a filter setter so changing it always returns to the first page. */
  const onFilter = <T,>(set: (v: T) => void) => (v: T) => { set(v); resetPaging(); };

  const invalidate = () => {
    list.refetch();
    utils.orders.invalidate();
    utils.dashboard.invalidate();
  };

  const ship = trpc.orders.ship.useMutation({
    onSuccess: (r) => { toast.success(`AWB ${r.awb} · ${r.courier}`); invalidate(); },
    onError: (e) => { toast.error(e.message, { description: "Order unchanged — retry from order details." }); invalidate(); },
  });
  const assign = trpc.orders.assign.useMutation({
    onSuccess: (r) => { toast.success(`${r.count} order(s) assigned`); setSelected(new Set()); invalidate(); },
    onError: (e) => toast.error(e.message),
  });

  const toggleAll = (checked: boolean) => {
    setSelected(checked ? new Set(rows.map((o) => o.id)) : new Set());
  };
  const toggleOne = (id: number, checked: boolean) => {
    const next = new Set(selected);
    if (checked) next.add(id); else next.delete(id);
    setSelected(next);
  };

  const showShipmentCols = scope === "fulfilled";
  const showCancelCols = scope === "cancelled";
  /**
   * New Orders are all pre-fulfilment, so the status column adds little and the
   * assignee is managed from the order drawer. Fulfilled and Cancelled keep
   * both, where the status genuinely varies (manifested / scanned / completed).
   */
  const showStatusCols = scope !== "new";

  return (
    <div>
      {/* Store tabs */}
      <div className="mb-4 flex flex-wrap gap-1.5">
        <Button size="sm" variant={storeId === undefined ? "default" : "outline"}
          className={cn("h-8 text-xs", storeId === undefined && "bg-indigo-600 hover:bg-indigo-700")}
          onClick={() => onFilter(setStoreId)(undefined)}>
          All Stores
        </Button>
        {stores.data?.map((s) => (
          <Button key={s.id} size="sm" variant={storeId === s.id ? "default" : "outline"}
            className={cn("h-8 gap-1.5 text-xs", storeId === s.id && "bg-indigo-600 hover:bg-indigo-700")}
            onClick={() => onFilter(setStoreId)(s.id)}>
            <span className="flex h-4 w-4 items-center justify-center rounded text-[8px] font-bold text-white" style={{ backgroundColor: s.logoColor }}>
              {s.name.split(" ").map((w) => w[0]).slice(0, 2).join("")}
            </span>
            {s.name}
          </Button>
        ))}
      </div>

      {/* Filter bar */}
      <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-3">
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
          <Input
            value={search}
            onChange={(e) => onFilter(setSearch)(e.target.value)}
            placeholder="Order ID, customer, phone, SKU, AWB…"
            className="h-8 w-64 pl-8 text-xs"
          />
        </div>
        <Input type="date" value={from} onChange={(e) => onFilter(setFrom)(e.target.value)} className="h-8 w-36 text-xs" title="From date" />
        <Input type="date" value={to} onChange={(e) => onFilter(setTo)(e.target.value)} className="h-8 w-36 text-xs" title="To date" />
        <Select value={payment} onValueChange={onFilter(setPayment)}>
          <SelectTrigger className="h-8 w-32 text-xs"><SelectValue placeholder="Payment" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Payments</SelectItem>
            <SelectItem value="paid">Paid</SelectItem>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="cod">COD</SelectItem>
          </SelectContent>
        </Select>
        <Select value={status} onValueChange={onFilter(setStatus)}>
          <SelectTrigger className="h-8 w-40 text-xs"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Statuses</SelectItem>
            {STATUS_OPTIONS.map((s) => (
              <SelectItem key={s} value={s}>{s.replace("_", " ")}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={assigned} onValueChange={onFilter(setAssigned)}>
          <SelectTrigger className="h-8 w-36 text-xs"><SelectValue placeholder="Assigned" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Users</SelectItem>
            <SelectItem value="unassigned">Unassigned</SelectItem>
            {directory.data?.map((u) => (
              <SelectItem key={u.id} value={String(u.id)}>{u.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {showShipmentCols && (
          <Select value={courier} onValueChange={onFilter(setCourier)}>
            <SelectTrigger className="h-8 w-36 text-xs"><SelectValue placeholder="Courier" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Couriers</SelectItem>
              {couriers.data?.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        <Select value={sort} onValueChange={onFilter(setSort)}>
          <SelectTrigger className="h-8 w-36 text-xs"><SelectValue placeholder="Sort" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="date_desc">Newest first</SelectItem>
            <SelectItem value="date_asc">Oldest first</SelectItem>
            <SelectItem value="amount_desc">Amount high→low</SelectItem>
            <SelectItem value="amount_asc">Amount low→high</SelectItem>
          </SelectContent>
        </Select>
        <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={() => {
          setSearch(""); setPayment("all"); setStatus("all"); setAssigned("all"); setCourier("all"); setFrom(""); setTo(""); resetPaging();
        }}>
          <RotateCcw className="mr-1 h-3.5 w-3.5" /> Reset
        </Button>
        {selected.size > 0 && user && can(user.role, "assignOrders") && (
          <Select onValueChange={(v) => assign.mutate({ orderIds: [...selected], userId: v === "none" ? null : Number(v) })}>
            <SelectTrigger className="h-8 w-44 border-indigo-300 bg-indigo-50 text-xs font-medium text-indigo-700">
              <UserPlus className="mr-1 h-3.5 w-3.5" />
              <SelectValue placeholder={`Assign ${selected.size} selected…`} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Unassign</SelectItem>
              {directory.data?.map((u) => (
                <SelectItem key={u.id} value={String(u.id)}>{u.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <Table>
          <TableHeader>
            <TableRow className="bg-slate-50">
              <TableHead className="w-8">
                <Checkbox
                  checked={!!rows.length && selected.size === rows.length}
                  onCheckedChange={(c) => toggleAll(!!c)}
                />
              </TableHead>
              <TableHead className="text-xs whitespace-nowrap">Order ID</TableHead>
              <TableHead className="text-xs whitespace-nowrap">Store</TableHead>
              <TableHead className="text-xs whitespace-nowrap">Date</TableHead>
              <TableHead className="text-xs w-1/2">Customer</TableHead>
              <TableHead className="text-xs w-1/2">Product</TableHead>
              <TableHead className="text-xs whitespace-nowrap">Qty</TableHead>
              <TableHead className="text-xs whitespace-nowrap text-right">Value</TableHead>
              <TableHead className="text-xs whitespace-nowrap">Payment</TableHead>
              {showShipmentCols && (
                <>
                  <TableHead className="text-xs">Courier</TableHead>
                  <TableHead className="text-xs">AWB</TableHead>
                  <TableHead className="text-xs">Manifest</TableHead>
                  <TableHead className="text-xs">Scan</TableHead>
                </>
              )}
              {showCancelCols && (
                <>
                  <TableHead className="text-xs">Cancelled On</TableHead>
                  <TableHead className="text-xs">Reason</TableHead>
                  <TableHead className="text-xs">Refund</TableHead>
                </>
              )}
              {showStatusCols && (
                <>
                  <TableHead className="text-xs">Status</TableHead>
                  <TableHead className="text-xs">Assigned</TableHead>
                </>
              )}
              <TableHead className="text-xs whitespace-nowrap text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.isLoading && (
              <TableRow><TableCell colSpan={16} className="py-10 text-center">
                <Loader2 className="mx-auto h-6 w-6 animate-spin text-indigo-600" />
              </TableCell></TableRow>
            )}
            {!list.isLoading && rows.length === 0 && (
              <TableRow><TableCell colSpan={16} className="py-10 text-center text-sm text-slate-400">
                No orders match these filters.
              </TableCell></TableRow>
            )}
            {rows.map((o) => {
              const ms = manifestScanStatus(o.status as OrderStatusKey);
              const firstItem = o.items[0];
              return (
                <TableRow key={o.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setDrawerId(o.id)}>
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <Checkbox checked={selected.has(o.id)} onCheckedChange={(c) => toggleOne(o.id, !!c)} />
                  </TableCell>
                  <TableCell className="whitespace-nowrap font-mono text-xs font-semibold">
                    {o.orderNumber}
                    {o.addressComplete === false && (
                      <span
                        title="Missing shipping details — cannot be shipped until completed"
                        className="ml-1.5 rounded border border-amber-200 bg-amber-50 px-1 py-0.5 font-sans text-[10px] font-semibold text-amber-700"
                      >
                        Needs info
                      </span>
                    )}
                  </TableCell>
                  <TableCell><StoreChip name={o.store.name} color={o.store.logoColor} /></TableCell>
                  <TableCell className="whitespace-nowrap text-xs text-slate-600">{fmtDate(o.orderDate)}</TableCell>
                  <TableCell>
                    <p className="text-xs font-medium">{o.customerName}</p>
                    <p className="text-[11px] text-slate-400">{o.customerPhone}</p>
                  </TableCell>
                  <TableCell className="max-w-0">
                    <p className="truncate text-xs">{firstItem?.productName}{o.items.length > 1 ? ` +${o.items.length - 1}` : ""}</p>
                    <p className="truncate font-mono text-[10px] text-slate-400">{firstItem?.sku} · {firstItem?.size}</p>
                  </TableCell>
                  <TableCell className="text-xs">{o.items.reduce((s, i) => s + i.quantity, 0)}</TableCell>
                  <TableCell className="text-right text-xs font-semibold">{inr(o.totalAmount)}</TableCell>
                  <TableCell><PaymentBadge status={o.paymentStatus} /></TableCell>
                  {showShipmentCols && (
                    <>
                      <TableCell className="text-xs">{o.shipment?.courier ?? "—"}</TableCell>
                      <TableCell className="font-mono text-[11px]">{o.shipment?.awb ?? "—"}</TableCell>
                      <TableCell><MiniBadge label={ms.manifest} tone={ms.manifest === "Pending" ? "warn" : ms.manifest === "—" ? "muted" : "ok"} /></TableCell>
                      <TableCell><MiniBadge label={ms.scan} tone={ms.scan === "Pending" ? "warn" : ms.scan === "—" ? "muted" : "ok"} /></TableCell>
                    </>
                  )}
                  {showCancelCols && (
                    <>
                      <TableCell className="text-xs text-slate-600">{fmtDate(o.cancelledAt)}</TableCell>
                      <TableCell className="max-w-40 truncate text-xs">{o.cancelReason ?? "—"}</TableCell>
                      <TableCell>
                        <MiniBadge
                          label={o.refundStatus === "none" ? "No refund" : o.refundStatus}
                          tone={o.refundStatus === "processed" ? "ok" : o.refundStatus === "pending" ? "warn" : "muted"}
                        />
                      </TableCell>
                    </>
                  )}
                  {showStatusCols && (
                    <>
                      <TableCell><StatusBadge status={o.status} /></TableCell>
                      <TableCell>
                        {o.assignedTo?.id ? (
                          <span className="flex items-center gap-1.5">
                            <Avatar name={o.assignedTo.name} color={o.assignedTo.avatarColor} size="h-5 w-5 text-[9px]" />
                            <span className="text-xs">{o.assignedTo.name.split(" ")[0]}</span>
                          </span>
                        ) : <span className="text-[11px] text-slate-400">—</span>}
                      </TableCell>
                    </>
                  )}
                  <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                    {scope === "new" && user && can(user.role, "shipOrders") && (
                      <Button
                        size="sm"
                        className="h-7 bg-indigo-600 text-xs hover:bg-indigo-700"
                        disabled={ship.isPending || o.addressComplete === false}
                        title={
                          o.addressComplete === false
                            ? "Shipping details are incomplete — this order cannot be shipped"
                            : undefined
                        }
                        onClick={() => ship.mutate({ orderId: o.id })}
                      >
                        {ship.isPending ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <Truck className="mr-1 h-3 w-3" />}
                        {o.shipment?.lastError ? "Retry" : "Ship"}
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setDrawerId(o.id)}>
                      View
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      {/* Pagination */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate-500">
          {total === 0 ? "No orders" : `Showing ${firstRow}–${lastRow} of ${total} order(s)`}
        </p>
        <div className="flex items-center gap-2">
          <Select
            value={String(pageSize)}
            onValueChange={(v) => { setPageSize(Number(v)); resetPaging(); }}
          >
            <SelectTrigger className="h-8 w-28 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              {[25, 50, 100, 200].map((n) => (
                <SelectItem key={n} value={String(n)}>{n} / page</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            size="sm" variant="outline" className="h-8 text-xs"
            disabled={currentPage <= 1 || list.isFetching}
            onClick={() => { setPage((p) => Math.max(1, p - 1)); setSelected(new Set()); }}
          >
            Previous
          </Button>
          <span className="min-w-24 text-center text-xs text-slate-600">
            Page {currentPage} of {totalPages}
          </span>
          <Button
            size="sm" variant="outline" className="h-8 text-xs"
            disabled={currentPage >= totalPages || list.isFetching}
            onClick={() => { setPage((p) => p + 1); setSelected(new Set()); }}
          >
            Next
          </Button>
        </div>
      </div>

      <OrderDrawer orderId={drawerId} onClose={() => setDrawerId(null)} />
    </div>
  );
}
