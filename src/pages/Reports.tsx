import {
  BarChart, Bar, LineChart, Line, PieChart, Pie, Cell, XAxis, YAxis,
  CartesianGrid, Tooltip, ResponsiveContainer, Legend,
} from "recharts";
import { trpc } from "@/providers/trpc";
import { inr, STATUS_META, type OrderStatusKey } from "@/lib/format";
import { PageHeader } from "@/components/Shared";
import { Avatar } from "@/components/Layout";
import { ROLE_META } from "@/lib/permissions";
import { cn } from "@/lib/utils";

const COURIER_COLORS = ["#6366f1", "#06b6d4", "#f59e0b", "#22c55e", "#ec4899"];
const PAYMENT_COLORS: Record<string, string> = { upi: "#6366f1", card: "#06b6d4", cod: "#f59e0b", netbanking: "#22c55e", wallet: "#ec4899" };

export default function Reports() {
  const r = trpc.reports.summary.useQuery();

  return (
    <div className="p-6">
      <PageHeader title="Reports" subtitle="Sales, courier and team performance across all stores" />

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="mb-3 text-sm font-semibold">Revenue — Last 30 Days</h3>
          <div className="h-64">
            <ResponsiveContainer>
              <LineChart data={r.data?.dailyRevenue ?? []}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="day" tick={{ fontSize: 10 }} tickFormatter={(d: string) => d.slice(5)} />
                <YAxis tick={{ fontSize: 10 }} tickFormatter={(v: number) => `₹${Math.round(v / 1000)}k`} />
                <Tooltip formatter={(v: number) => inr(v)} />
                <Line type="monotone" dataKey="revenue" name="Revenue" stroke="#6366f1" strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="mb-3 text-sm font-semibold">Revenue by Store</h3>
          <div className="h-64">
            <ResponsiveContainer>
              <BarChart data={r.data?.revenueByStore ?? []}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 10 }} tickFormatter={(v: number) => `₹${Math.round(v / 1000)}k`} />
                <Tooltip formatter={(v: number) => inr(v)} />
                <Bar dataKey="revenue" name="Revenue" radius={[4, 4, 0, 0]}>
                  {(r.data?.revenueByStore ?? []).map((s) => (
                    <Cell key={s.name} fill={s.logoColor} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="mb-3 text-sm font-semibold">Shipments by Courier</h3>
          <div className="h-56">
            <ResponsiveContainer>
              <PieChart>
                <Pie data={r.data?.byCourier ?? []} dataKey="n" nameKey="courier" outerRadius={80} paddingAngle={2}>
                  {(r.data?.byCourier ?? []).map((c, i) => (
                    <Cell key={c.courier} fill={COURIER_COLORS[i % COURIER_COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 11 }} />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="mb-3 text-sm font-semibold">Payment Methods</h3>
          <div className="h-56">
            <ResponsiveContainer>
              <PieChart>
                <Pie data={r.data?.byPayment ?? []} dataKey="n" nameKey="method" innerRadius={50} outerRadius={80} paddingAngle={2}>
                  {(r.data?.byPayment ?? []).map((p) => (
                    <Cell key={p.method} fill={PAYMENT_COLORS[p.method] ?? "#94a3b8"} />
                  ))}
                </Pie>
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 11 }} formatter={(v: string) => v.toUpperCase()} />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Funnel */}
      <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
        <h3 className="mb-3 text-sm font-semibold">Order Status Funnel</h3>
        <div className="flex flex-wrap gap-2">
          {(["new", "processing", "shipment_created", "fulfilled", "manifested", "scanned", "completed", "cancelled"] as OrderStatusKey[]).map((s) => {
            const row = r.data?.funnel.find((f) => f.status === s);
            return (
              <div key={s} className={cn("flex-1 min-w-28 rounded-lg border p-3 text-center", STATUS_META[s].cls)}>
                <p className="text-xl font-bold">{row?.n ?? 0}</p>
                <p className="text-[11px] font-medium">{STATUS_META[s].label}</p>
              </div>
            );
          })}
        </div>
      </div>

      {/* Team performance */}
      <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
        <h3 className="mb-3 text-sm font-semibold">Team Performance</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-100 text-left text-xs text-slate-500">
                <th className="pb-2 font-medium">Team Member</th>
                <th className="pb-2 font-medium">Role</th>
                <th className="pb-2 text-right font-medium">Assigned</th>
                <th className="pb-2 text-right font-medium">Shipped</th>
                <th className="pb-2 text-right font-medium">Scanned</th>
              </tr>
            </thead>
            <tbody>
              {r.data?.team.map((u) => (
                <tr key={u.id} className="border-b border-slate-50 last:border-0">
                  <td className="py-2.5">
                    <span className="flex items-center gap-2">
                      <Avatar name={u.name} color={u.avatarColor} size="h-7 w-7 text-[10px]" />
                      <span className="text-xs font-semibold">{u.name}</span>
                    </span>
                  </td>
                  <td><span className={cn("rounded px-1.5 py-0.5 text-[10px] font-semibold", ROLE_META[u.role].cls)}>{ROLE_META[u.role].label}</span></td>
                  <td className="text-right text-xs font-semibold">{u.assigned}</td>
                  <td className="text-right text-xs font-semibold">{u.shipped}</td>
                  <td className="text-right text-xs font-semibold">{u.scanned}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
