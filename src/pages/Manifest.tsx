import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import {
  ScanBarcode, Plus, Loader2, CheckCircle2, AlertTriangle, XCircle,
  Lock, Camera, CameraOff, ArrowLeft, Package, ExternalLink,
} from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/providers/trpc";
import { useAuth } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { fmtDateTime, fmtDate, inr } from "@/lib/format";
import { PageHeader, StatusBadge, StoreChip } from "@/components/Shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";

type ScanResult =
  | { kind: "success"; message: string }
  | { kind: "duplicate"; message: string }
  | { kind: "error"; message: string };

function CameraScanner({ onScan, onClose }: { onScan: (code: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let stopped = false;
    let scanner: { stop: () => Promise<void>; clear: () => void } | null = null;
    import("html5-qrcode").then(({ Html5Qrcode }) => {
      if (stopped || !ref.current) return;
      const id = "camera-reader";
      ref.current.id = id;
      const s = new Html5Qrcode(id);
      scanner = s;
      s.start(
        { facingMode: "environment" },
        { fps: 8, qrbox: { width: 240, height: 160 } },
        (decoded) => { onScan(decoded); },
        () => {},
      ).catch(() => setError("Camera unavailable — use a USB barcode scanner or type the code manually."));
    }).catch(() => setError("Camera scanning failed to load."));
    return () => {
      stopped = true;
      scanner?.stop().then(() => scanner?.clear()).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
      <div className="mb-2 flex items-center justify-between">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"><Camera className="h-3.5 w-3.5" /> Camera scanner</p>
        <button onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-200"><CameraOff className="h-4 w-4" /></button>
      </div>
      {error ? <p className="text-xs text-amber-600">{error}</p> : <div ref={ref} className="overflow-hidden rounded-lg" />}
    </div>
  );
}

export default function Manifest() {
  const { id } = useParams<{ id: string }>();
  return id ? <ManifestDetail id={Number(id)} /> : <ManifestList />;
}

/* ------------------------------- List view -------------------------------- */

function ManifestList() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const utils = trpc.useUtils();
  const list = trpc.manifests.list.useQuery();
  const couriers = trpc.manifests.couriers.useQuery();
  const [open, setOpen] = useState(false);
  const [courier, setCourier] = useState("");

  const create = trpc.manifests.create.useMutation({
    onSuccess: (m) => {
      toast.success(`Manifest ${m?.manifestNumber} created`);
      setOpen(false);
      utils.manifests.invalidate();
      if (m) navigate(`/manifest/${m.id}`);
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <div className="p-6">
      <PageHeader title="Manifest Management" subtitle="Scan fulfilled orders into courier manifests for warehouse handover">
        {user && can(user.role, "manageManifests") && (
          <Button className="bg-indigo-600 hover:bg-indigo-700" onClick={() => setOpen(true)}>
            <Plus className="mr-1.5 h-4 w-4" /> New Manifest
          </Button>
        )}
      </PageHeader>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {list.data?.map((m) => (
          <button
            key={m.id}
            onClick={() => navigate(`/manifest/${m.id}`)}
            className="rounded-xl border border-slate-200 bg-white p-5 text-left transition-shadow hover:shadow-md"
          >
            <div className="flex items-center justify-between">
              <p className="font-mono text-sm font-bold">{m.manifestNumber}</p>
              <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-bold uppercase",
                m.status === "open" ? "bg-green-100 text-green-700" : "bg-slate-200 text-slate-500")}>
                {m.status}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500">{m.courier} · {fmtDate(m.createdAt)}</p>
            <div className="mt-4 flex items-center justify-between text-xs">
              <span className="text-slate-500">Scanned <b className="text-slate-800">{m.scanned}</b></span>
              <span className="text-slate-500">Pending <b className="text-amber-600">{m.pending}</b></span>
              <span className="font-bold text-indigo-600">{m.progress}%</span>
            </div>
            <Progress value={m.progress} className="mt-2 h-2" />
          </button>
        ))}
        {list.data?.length === 0 && (
          <p className="col-span-full rounded-xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-400">
            No manifests yet — create one to start scanning.
          </p>
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Create Manifest</DialogTitle></DialogHeader>
          <p className="text-xs text-slate-500">Fulfilled orders for this courier will be scanned into this manifest.</p>
          <Select value={courier} onValueChange={setCourier}>
            <SelectTrigger><SelectValue placeholder="Select courier partner" /></SelectTrigger>
            <SelectContent>
              {couriers.data?.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
            </SelectContent>
          </Select>
          <DialogFooter>
            <Button disabled={!courier || create.isPending} onClick={() => create.mutate({ courier })}>
              {create.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              Create
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ------------------------------ Detail view ------------------------------- */

function ManifestDetail({ id }: { id: number }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const utils = trpc.useUtils();
  const detail = trpc.manifests.byId.useQuery({ id }, { refetchInterval: 0 });
  const [code, setCode] = useState("");
  const [result, setResult] = useState<ScanResult | null>(null);
  const [lastOrder, setLastOrder] = useState<number | null>(null);
  const [camera, setCamera] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const m = detail.data;
  const lastScanned = m?.items.find((i) => i.orderId === lastOrder)?.order ?? m?.items[0]?.order;

  const scan = trpc.manifests.scan.useMutation({
    onSuccess: (r) => {
      setResult({ kind: "success", message: "Order added successfully" });
      setLastOrder(r.order.id);
      utils.manifests.invalidate();
      detail.refetch();
    },
    onError: (e) => {
      const dup = e.message.toLowerCase().includes("already added to this manifest");
      const notFound = e.message.toLowerCase().includes("not found");
      setResult({
        kind: dup ? "duplicate" : "error",
        message: notFound ? "Order not found" : e.message,
      });
    },
  });
  const close = trpc.manifests.close.useMutation({
    onSuccess: (r) => {
      toast.success("Manifest closed — orders marked completed", {
        description:
          r.documents.length === 0
            ? "No Shiprocket manifest document was produced."
            : `${r.documents.length} Shiprocket manifest document(s) generated` +
              (r.skipped ? ` · ${r.skipped} order(s) not on it` : ""),
      });
      utils.manifests.invalidate();
      detail.refetch();
    },
    onError: (e) => toast.error(e.message),
  });

  const doScan = (value: string) => {
    const v = value.trim();
    if (!v || scan.isPending || !m || m.status === "closed") return;
    scan.mutate({ manifestId: id, code: v });
    setCode("");
    inputRef.current?.focus();
  };

  useEffect(() => { inputRef.current?.focus(); }, [id]);

  return (
    <div className="p-6">
      <button onClick={() => navigate("/manifest")} className="mb-3 flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-800">
        <ArrowLeft className="h-3.5 w-3.5" /> All manifests
      </button>

      {m && (
        <>
          <PageHeader
            title={`Manifest ${m.manifestNumber}`}
            subtitle={`${m.courier} · Created ${fmtDateTime(m.createdAt)} · ${m.status === "closed" ? `Closed ${fmtDateTime(m.closedAt)}` : "Open"}`}
          >
            {m.status === "open" && user && can(user.role, "closeManifests") && (
              <Button variant="outline" className="border-amber-300 text-amber-700 hover:bg-amber-50"
                disabled={close.isPending} onClick={() => close.mutate({ id })}>
                <Lock className="mr-1.5 h-4 w-4" /> Close & Handover ({m.scanned} orders)
              </Button>
            )}
          </PageHeader>

          {/*
            Real Shiprocket manifest PDFs — one per store's account.

            `?? []` is load-bearing: manifests created before this field existed
            have no `manifestDocuments` at all (a Mongoose default only applies
            on write), and reading `.length` off undefined crashes the whole
            page render.
          */}
          {(m.manifestDocuments ?? []).length > 0 && (
            <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs">
              <span className="font-medium text-slate-500">Shiprocket manifest:</span>
              {(m.manifestDocuments ?? []).map((d, i) => (
                <a
                  key={d.url}
                  href={d.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:underline"
                >
                  {(m.manifestDocuments ?? []).length > 1 ? `Document ${i + 1}` : "Open PDF"}
                  <ExternalLink className="h-3 w-3" />
                </a>
              ))}
            </div>
          )}

          <div className="grid gap-4 lg:grid-cols-5">
            {/* Scanner panel */}
            <div className="space-y-4 lg:col-span-2">
              <div className="rounded-2xl border-2 border-indigo-200 bg-white p-5">
                <h3 className="flex items-center gap-2 text-sm font-bold text-indigo-700">
                  <ScanBarcode className="h-5 w-5" /> Scan Order / AWB
                </h3>
                <Input
                  ref={inputRef}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  /*
                   * Read the value straight off the input, not from React state.
                   *
                   * A keyboard-wedge scanner types the whole code and the Enter
                   * key within a few milliseconds. React batches state updates,
                   * so the last character's `onChange` can still be pending when
                   * this Enter handler runs — `code` would then be one character
                   * short and the scan would fail as "order not found". The DOM
                   * value is always current.
                   */
                  onKeyDown={(e) => {
                    if (e.key !== "Enter") return;
                    e.preventDefault();
                    doScan(e.currentTarget.value);
                  }}
                  placeholder={m.status === "closed" ? "Manifest closed" : "Scan barcode or type order # / AWB, press Enter"}
                  disabled={m.status === "closed"}
                  className="mt-3 h-14 border-2 border-dashed border-indigo-300 text-center font-mono text-lg tracking-wide focus-visible:ring-indigo-400"
                />
                <div className="mt-3 flex gap-2">
                  <Button className="flex-1 bg-indigo-600 hover:bg-indigo-700" disabled={!code.trim() || scan.isPending || m.status === "closed"}
                    onClick={() => doScan(code)}>
                    {scan.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <ScanBarcode className="mr-1.5 h-4 w-4" />}
                    Add to Manifest
                  </Button>
                  <Button variant="outline" onClick={() => setCamera((c) => !c)}>
                    <Camera className="mr-1.5 h-4 w-4" /> {camera ? "Hide" : "Camera"}
                  </Button>
                </div>
                <p className="mt-2 text-center text-[11px] text-slate-400">
                  Works with USB/Bluetooth barcode scanners (keyboard wedge), camera, or manual entry.
                </p>
              </div>

              {camera && <CameraScanner onScan={(c) => doScan(c)} onClose={() => setCamera(false)} />}

              {result && (
                <div className={cn("flex items-start gap-3 rounded-xl border p-4",
                  result.kind === "success" && "border-green-300 bg-green-50",
                  result.kind === "duplicate" && "border-amber-300 bg-amber-50",
                  result.kind === "error" && "border-red-300 bg-red-50")}>
                  {result.kind === "success" && <CheckCircle2 className="h-6 w-6 shrink-0 text-green-600" />}
                  {result.kind === "duplicate" && <AlertTriangle className="h-6 w-6 shrink-0 text-amber-600" />}
                  {result.kind === "error" && <XCircle className="h-6 w-6 shrink-0 text-red-600" />}
                  <div>
                    <p className={cn("text-sm font-bold",
                      result.kind === "success" && "text-green-700",
                      result.kind === "duplicate" && "text-amber-700",
                      result.kind === "error" && "text-red-700")}>
                      {result.message}
                    </p>
                  </div>
                </div>
              )}

              {/* Last scanned order verification */}
              {lastScanned && (
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Last scanned — verify</p>
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="font-mono text-sm font-bold">{lastScanned.orderNumber}</p>
                      <p className="text-xs text-slate-600">{lastScanned.customerName} · {lastScanned.city}, {lastScanned.state}</p>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        {lastScanned.items.map((i) => `${i.productName} (${i.size})`).join(", ")}
                      </p>
                    </div>
                    <div className="text-right">
                      <StoreChip name={lastScanned.store.name} color={lastScanned.store.logoColor} />
                      <p className="mt-1 text-sm font-bold">{inr(lastScanned.totalAmount)}</p>
                      <StatusBadge status={lastScanned.status} />
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Progress + items */}
            <div className="space-y-4 lg:col-span-3">
              <div className="grid grid-cols-4 gap-3">
                {[
                  { label: "Total Orders", value: m.total },
                  { label: "Scanned", value: m.scanned },
                  { label: "Pending", value: m.pending },
                  { label: "Progress", value: `${m.progress}%` },
                ].map((s) => (
                  <div key={s.label} className="rounded-xl border border-slate-200 bg-white p-3 text-center">
                    <p className="text-[11px] text-slate-500">{s.label}</p>
                    <p className="mt-1 text-xl font-bold">{s.value}</p>
                  </div>
                ))}
              </div>
              <Progress value={m.progress} className="h-2.5" />

              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-slate-50">
                      <TableHead className="text-xs">Order</TableHead>
                      <TableHead className="text-xs">Store</TableHead>
                      <TableHead className="text-xs">Customer</TableHead>
                      <TableHead className="text-xs">AWB</TableHead>
                      <TableHead className="text-xs text-right">Value</TableHead>
                      <TableHead className="text-xs">Scanned At</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {m.items.length === 0 && (
                      <TableRow><TableCell colSpan={6} className="py-8 text-center text-sm text-slate-400">
                        <Package className="mx-auto mb-2 h-6 w-6 text-slate-300" />
                        No orders scanned yet.
                      </TableCell></TableRow>
                    )}
                    {m.items.map((i) => (
                      <TableRow key={i.id} className={cn(i.orderId === lastOrder && "bg-green-50")}>
                        <TableCell className="font-mono text-xs font-semibold">{i.order.orderNumber}</TableCell>
                        <TableCell><StoreChip name={i.order.store.name} color={i.order.store.logoColor} /></TableCell>
                        <TableCell className="text-xs">{i.order.customerName}</TableCell>
                        <TableCell className="font-mono text-[11px]">{i.order.shipment?.awb}</TableCell>
                        <TableCell className="text-right text-xs font-semibold">{inr(i.order.totalAmount)}</TableCell>
                        <TableCell className="text-xs text-slate-500">{fmtDateTime(i.scannedAt)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          </div>
        </>
      )}
      {detail.isLoading && (
        <div className="flex h-64 items-center justify-center"><Loader2 className="h-7 w-7 animate-spin text-indigo-600" /></div>
      )}
    </div>
  );
}
