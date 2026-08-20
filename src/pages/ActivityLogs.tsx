import { useState } from "react";
import { Search, Loader2, RotateCcw } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { fmtDate, fmtTime } from "@/lib/format";
import { PageHeader } from "@/components/Shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

const MODULES = ["auth", "orders", "shipping", "manifest", "stores", "users", "comments"];
const MODULE_COLORS: Record<string, string> = {
  auth: "bg-slate-200 text-slate-600",
  orders: "bg-blue-100 text-blue-700",
  shipping: "bg-indigo-100 text-indigo-700",
  manifest: "bg-cyan-100 text-cyan-700",
  stores: "bg-violet-100 text-violet-700",
  users: "bg-pink-100 text-pink-700",
  comments: "bg-amber-100 text-amber-700",
};

export default function ActivityLogs() {
  const [userId, setUserId] = useState("all");
  const [module, setModule] = useState("all");
  const [storeId, setStoreId] = useState("all");
  const [action, setAction] = useState("");
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const directory = trpc.users.directory.useQuery();
  const stores = trpc.stores.list.useQuery();
  const list = trpc.logs.list.useQuery({
    userId: userId === "all" ? undefined : Number(userId),
    module: module === "all" ? undefined : module,
    storeId: storeId === "all" ? undefined : Number(storeId),
    action: action || undefined,
    search: search || undefined,
    from: from ? new Date(from + "T00:00:00") : undefined,
    to: to ? new Date(to + "T23:59:59") : undefined,
  });

  return (
    <div className="p-6">
      <PageHeader title="System Activity Log" subtitle="Complete audit trail of every action in the CRM (Admin / Manager)" />

      <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-3">
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search actions, details, users…" className="h-8 w-56 pl-8 text-xs" />
        </div>
        <Select value={userId} onValueChange={setUserId}>
          <SelectTrigger className="h-8 w-36 text-xs"><SelectValue placeholder="User" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Users</SelectItem>
            {directory.data?.map((u) => <SelectItem key={u.id} value={String(u.id)}>{u.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={module} onValueChange={setModule}>
          <SelectTrigger className="h-8 w-32 text-xs"><SelectValue placeholder="Module" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Modules</SelectItem>
            {MODULES.map((m) => <SelectItem key={m} value={m} className="capitalize">{m}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={storeId} onValueChange={setStoreId}>
          <SelectTrigger className="h-8 w-40 text-xs"><SelectValue placeholder="Store" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Stores</SelectItem>
            {stores.data?.map((s) => <SelectItem key={s.id} value={String(s.id)}>{s.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Input value={action} onChange={(e) => setAction(e.target.value)} placeholder="Action contains…" className="h-8 w-36 text-xs" />
        <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-8 w-36 text-xs" />
        <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-8 w-36 text-xs" />
        <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={() => {
          setUserId("all"); setModule("all"); setStoreId("all"); setAction(""); setSearch(""); setFrom(""); setTo("");
        }}>
          <RotateCcw className="mr-1 h-3.5 w-3.5" /> Reset
        </Button>
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <Table>
          <TableHeader>
            <TableRow className="bg-slate-50">
              <TableHead className="text-xs">Time</TableHead>
              <TableHead className="text-xs">User</TableHead>
              <TableHead className="text-xs">Module</TableHead>
              <TableHead className="text-xs">Action</TableHead>
              <TableHead className="text-xs">Change</TableHead>
              <TableHead className="text-xs">Order</TableHead>
              <TableHead className="text-xs">Store</TableHead>
              <TableHead className="text-xs">Details</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.isLoading && (
              <TableRow><TableCell colSpan={8} className="py-10 text-center">
                <Loader2 className="mx-auto h-6 w-6 animate-spin text-indigo-600" />
              </TableCell></TableRow>
            )}
            {list.data?.length === 0 && (
              <TableRow><TableCell colSpan={8} className="py-10 text-center text-sm text-slate-400">No log entries match.</TableCell></TableRow>
            )}
            {list.data?.map((l) => (
              <TableRow key={l.id}>
                <TableCell className="whitespace-nowrap text-[11px] text-slate-500">{fmtDate(l.createdAt)} {fmtTime(l.createdAt)}</TableCell>
                <TableCell>
                  <p className="text-xs font-semibold">{l.userName}</p>
                  <p className="text-[10px] capitalize text-slate-400">{l.userRole}</p>
                </TableCell>
                <TableCell>
                  <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-semibold capitalize", MODULE_COLORS[l.module] ?? "bg-slate-100 text-slate-600")}>
                    {l.module}
                  </span>
                </TableCell>
                <TableCell className="max-w-56 text-xs font-medium">{l.action}</TableCell>
                <TableCell className="whitespace-nowrap text-[11px] text-slate-500">
                  {l.prevValue || l.newValue ? `${l.prevValue ?? "—"} → ${l.newValue ?? "—"}` : "—"}
                </TableCell>
                <TableCell className="font-mono text-[11px]">{l.order?.orderNumber ?? "—"}</TableCell>
                <TableCell className="text-[11px]">{l.store?.name ?? "—"}</TableCell>
                <TableCell className="max-w-60 truncate text-[11px] text-slate-500" title={l.details ?? ""}>{l.details ?? "—"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <p className="mt-2 text-xs text-slate-400">{list.data?.length ?? 0} entries (latest first) · Logs are immutable</p>
    </div>
  );
}
