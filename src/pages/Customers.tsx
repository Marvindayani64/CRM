import { useState } from "react";
import { Search, Loader2 } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { fmtDate, inr } from "@/lib/format";
import { PageHeader } from "@/components/Shared";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export default function Customers() {
  const [search, setSearch] = useState("");
  const list = trpc.customers.list.useQuery({ search: search || undefined });

  return (
    <div className="p-6">
      <PageHeader title="Customers" subtitle="Customer base across all Shopify stores" />
      <div className="mb-3 rounded-xl border border-slate-200 bg-white p-3">
        <div className="relative max-w-sm">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name or phone…" className="h-8 pl-8 text-xs" />
        </div>
      </div>
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <Table>
          <TableHeader>
            <TableRow className="bg-slate-50">
              <TableHead className="text-xs">Customer</TableHead>
              <TableHead className="text-xs">Phone</TableHead>
              <TableHead className="text-xs">Email</TableHead>
              <TableHead className="text-xs">Location</TableHead>
              <TableHead className="text-xs text-right">Orders</TableHead>
              <TableHead className="text-xs text-right">Total Spent</TableHead>
              <TableHead className="text-xs">Last Order</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.isLoading && (
              <TableRow><TableCell colSpan={7} className="py-10 text-center">
                <Loader2 className="mx-auto h-6 w-6 animate-spin text-indigo-600" />
              </TableCell></TableRow>
            )}
            {list.data?.length === 0 && (
              <TableRow><TableCell colSpan={7} className="py-10 text-center text-sm text-slate-400">No customers found.</TableCell></TableRow>
            )}
            {list.data?.map((c, i) => (
              <TableRow key={i}>
                <TableCell className="text-xs font-semibold">{c.name}</TableCell>
                <TableCell className="text-xs">{c.phone}</TableCell>
                <TableCell className="max-w-52 truncate text-xs text-slate-500">{c.email}</TableCell>
                <TableCell className="text-xs text-slate-600">{c.city}, {c.state}</TableCell>
                <TableCell className="text-right text-xs font-semibold">{c.ordersCount}</TableCell>
                <TableCell className="text-right text-xs font-semibold">{inr(c.totalSpent)}</TableCell>
                <TableCell className="text-xs text-slate-500">{fmtDate(c.lastOrderAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
