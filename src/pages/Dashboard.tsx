import { useMemo, useState } from "react";
import {
  ShoppingCart, PackagePlus, Truck, PackageCheck, ScanBarcode,
  XCircle, IndianRupee, Boxes, ArrowRight,
} from "lucide-react";
import {
  AreaChart, Area, BarChart, Bar, PieChart, Pie, Cell, XAxis, YAxis,
  CartesianGrid, Tooltip, ResponsiveContainer, Legend,
} from "recharts";
import { trpc } from "@/providers/trpc";
import { PageHeader, StoreChip } from "@/components/Shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { inr, fmtDate, fmtTime, STATUS_META, type OrderStatusKey } from "@/lib/format";
import { cn } from "@/lib/utils";

type RangeKey = "today" | "yesterday" | "7d" | "30d" | "custom";

function rangeFor(key: RangeKey, customFrom: string, customTo: string): { from: Date; to: Date } {
  const now = new Date();
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const end = new Date(now); end.setHours(23, 59, 59, 999);
  switch (key) {
    case "today": return { from: start, to: end };
    case "yesterday": {
      const y = new Date(start); y.setDate(y.getDate() - 1);
      const ye = new Date(y); ye.setHours(23, 59, 59, 999);
      return { from: y, to: ye };
    }
    case "7d": { const f = new Date(start); f.setDate(f.getDate() - 6); return { from: f, to: end }; }
    case "30d": { const f = new Date(start); f.setDate(f.getDate() - 29); return { from: f, to: end }; }
    case "custom":
      return {
        from: customFrom ? new Date(customFrom + "T00:00:00") : start,
        to: customTo ? new Date(customTo + "T23:59:59") : end,
      };
  }
}

const RANGE_LABELS: Record<RangeKey, string> = {
  today: "Today", yesterday: "Yesterday", "7d": "Last 7 Days", "30d": "Last 30 Days", custom: "Custom",
};

const PIE_COLORS: Record<string, string> = {
  new: "#3b82f6", processing: "#f59e0b", shipment_created: "#f97316",
  fulfilled: "#8b5cf6", manifested: "#06b6d4", scanned: "#14b8a6",
  completed: "#22c55e", cancelled: "#ef4444",
};

export default function Dashboard() {
  const [range, setRange] = useState<RangeKey>("today");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const { from, to } = useMemo(() => rangeFor(range, customFrom, customTo), [range, customFrom, customTo]);
  const stats = trpc.dashboard.stats.useQuery({ from, to });

  const k = stats.data?.kpis;
  const cards = [
    { label: "Total Orders", value: k?.total, icon: ShoppingCart, tone: "text-slate-700 bg-slate-100" },
    { label: "New / Unprocessed", value: k?.newOrders, icon: PackagePlus, tone: "text-blue-700 bg-blue-100" },
    { label: "Ready to Ship", value: k?.readyToShip, icon: Boxes, tone: "text-amber-700 bg-amber-100" },
    { label: "Fulfilled", value: k?.fulfilled, icon: PackageCheck, tone: "text-violet-700 bg-violet-100" },
    { label: "Pending Manifest", value: k?.pendingManifest, icon: Truck, tone: "text-orange-700 bg-orange-100" },
    { label: "Scanned", value: k?.scanned, icon: ScanBarcode, tone: "text-cyan-700 bg-cyan-100" },
    { label: "Cancelled", value: k?.cancelled, icon: XCircle, tone: "text-red-700 bg-red-100" },
    { label: "Total Sales", value: k ? inr(k.totalSales) : undefined, icon: IndianRupee, tone: "text-green-700 bg-green-100" },
  ];

  return (
    <div className="p-6">
      <PageHeader title="Operations Dashboard" subtitle="Live view across all connected Shopify stores">
        <div className="flex flex-wrap items-center gap-1.5">
          {(Object.keys(RANGE_LABELS) as RangeKey[]).map((r) => (
            <Button key={r} size="sm" variant={range === r ? "default" : "outline"}
              className={cn("h-8 text-xs", range === r && "bg-indigo-600 hover:bg-indigo-700")}
              onClick={() => setRange(r)}>
              {RANGE_LABELS[r]}
            </Button>
          ))}
          {range === "custom" && (
            <>
              <Input type="date" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} className="h-8 w-36 text-xs" />
              <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
              <Input type="date" value={customTo} onChange={(e) => setCustomTo(e.target.value)} className="h-8 w-36 text-xs" />
            </>
          )}
        </div>
      </PageHeader>

      {/* KPI cards */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {cards.map((c) => (
          <div key={c.label} className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-slate-500">{c.label}</p>
              <span className={cn("rounded-lg p-1.5", c.tone)}><c.icon className="h-4 w-4" /></span>
            </div>
            <p className="mt-2 text-2xl font-bold tracking-tight">
              {stats.isLoading ? "…" : (c.value ?? 0)}
            </p>
          </div>
        ))}
      </div>

      {/* Charts row */}
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4 lg:col-span-2">
          <h3 className="mb-3 text-sm font-semibold">Orders & Sales Trend</h3>
          <div className="h-64">
            <ResponsiveContainer>
              <AreaChart data={stats.data?.trend ?? []}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="day" tick={{ fontSize: 10 }} tickFormatter={(d: string) => d.slice(5)} />
                <YAxis yAxisId="left" tick={{ fontSize: 10 }} allowDecimals={false} />
                <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 10 }} tickFormatter={(v: number) => `₹${Math.round(v / 1000)}k`} />
                <Tooltip formatter={(v: number, name: string) => (name === "Sales" ? inr(v) : v)} />
                <Legend />
                <Area yAxisId="left" type="monotone" dataKey="count" name="Orders" stroke="#6366f1" fill="#6366f1" fillOpacity={0.15} />
                <Area yAxisId="right" type="monotone" dataKey="value" name="Sales" stroke="#22c55e" fill="#22c55e" fillOpacity={0.1} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="mb-3 text-sm font-semibold">Orders by Status</h3>
          <div className="h-64">
            <ResponsiveContainer>
              <PieChart>
                <Pie data={stats.data?.byStatus ?? []} dataKey="count" nameKey="status" innerRadius={55} outerRadius={85} paddingAngle={2}>
                  {(stats.data?.byStatus ?? []).map((s) => (
                    <Cell key={s.status} fill={PIE_COLORS[s.status] ?? "#94a3b8"} />
                  ))}
                </Pie>
                <Tooltip formatter={(v: number, name: string) => [v, STATUS_META[name as OrderStatusKey]?.label ?? name]} />
                <Legend formatter={(v: string) => STATUS_META[v as OrderStatusKey]?.label ?? v} wrapperStyle={{ fontSize: 11 }} />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        {/* Orders by store */}
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="mb-3 text-sm font-semibold">Orders by Shopify Store</h3>
          <div className="h-56">
            <ResponsiveContainer>
              <BarChart data={stats.data?.byStore ?? []} layout="vertical">
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis type="number" tick={{ fontSize: 10 }} allowDecimals={false} />
                <YAxis type="category" dataKey="storeName" tick={{ fontSize: 11 }} width={110} />
                <Tooltip formatter={(v: number, name: string) => (name === "Revenue" ? inr(v) : v)} />
                <Bar dataKey="n" name="Orders" fill="#6366f1" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-2 space-y-1.5">
            {(stats.data?.byStore ?? []).map((s) => (
              <div key={s.storeId} className="flex items-center justify-between text-xs">
                <StoreChip name={s.storeName} color={s.logoColor} />
                <span className="font-semibold text-slate-700">{inr(s.value)}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Recent activity */}
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="mb-3 text-sm font-semibold">Recent Activity</h3>
          <div className="max-h-72 space-y-3 overflow-y-auto pr-1">
            {(stats.data?.recentLogs ?? []).map((l) => (
              <div key={l.id} className="border-b border-slate-50 pb-2 last:border-0">
                <p className="text-xs font-medium text-slate-800">{l.action}</p>
                <p className="text-[11px] text-slate-500">
                  {l.userName} · {l.order?.orderNumber ?? l.store?.name ?? "System"} · {fmtDate(l.createdAt)} {fmtTime(l.createdAt)}
                </p>
              </div>
            ))}
            {stats.data && stats.data.recentLogs.length === 0 && (
              <p className="text-xs text-slate-400">No activity yet.</p>
            )}
          </div>
        </div>

        {/* Team activity */}
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="mb-3 text-sm font-semibold">Team Activity</h3>
          <div className="space-y-2.5">
            {(stats.data?.teamActivity ?? []).map((t) => (
              <div key={t.userName} className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-indigo-100 text-[10px] font-bold text-indigo-700">
                    {t.userName.split(" ").map((w) => w[0]).slice(0, 2).join("")}
                  </span>
                  <div>
                    <p className="text-xs font-semibold">{t.userName}</p>
                    <p className="text-[10px] capitalize text-slate-400">{t.userRole}</p>
                  </div>
                </div>
                <span className="text-xs font-bold text-slate-700">{t.n} actions</span>
              </div>
            ))}
            {stats.data && stats.data.teamActivity.length === 0 && (
              <p className="text-xs text-slate-400">No team activity in this range.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
