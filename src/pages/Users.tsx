import { useState } from "react";
import { Plus, Loader2, Pencil, Power } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/providers/trpc";
import { useAuth } from "@/lib/auth";
import { ROLE_META, type RoleKey } from "@/lib/permissions";
import { fmtDate, timeAgo } from "@/lib/format";
import { PageHeader } from "@/components/Shared";
import { Avatar } from "@/components/Layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

const ROLE_DESCRIPTIONS: Record<RoleKey, string> = {
  admin: "Full access — users, permissions, stores, orders, shipping, manifests, reports, settings, logs",
  manager: "All stores & orders, ship, manifests, assign, comments, logs, reports — no system settings",
  operations: "View & ship orders, scan, manifests, comments — no users, stores or settings",
  viewer: "Read-only access across the CRM",
};

type EditState = {
  id: number;
  name: string;
  phone: string;
  role: RoleKey;
  password: string;
};

export default function Users() {
  const { user } = useAuth();
  const utils = trpc.useUtils();
  const list = trpc.users.list.useQuery(undefined, { enabled: user?.role === "admin" });
  const [addOpen, setAddOpen] = useState(false);
  const [edit, setEdit] = useState<EditState | null>(null);

  const [form, setForm] = useState({ name: "", email: "", phone: "", password: "", role: "operations" as RoleKey });

  const invalidate = () => { list.refetch(); utils.users.invalidate(); };

  const create = trpc.users.create.useMutation({
    onSuccess: () => { toast.success("User created"); setAddOpen(false); setForm({ name: "", email: "", phone: "", password: "", role: "operations" }); invalidate(); },
    onError: (e) => toast.error(e.message),
  });
  const update = trpc.users.update.useMutation({
    onSuccess: () => { toast.success("User updated"); setEdit(null); invalidate(); },
    onError: (e) => toast.error(e.message),
  });
  const toggle = trpc.users.toggleStatus.useMutation({
    onSuccess: (r) => { toast.success(`User ${r.status}`); invalidate(); },
    onError: (e) => toast.error(e.message),
  });

  if (user?.role !== "admin") {
    return (
      <div className="p-6">
        <PageHeader title="Users & Permissions" />
        <p className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Only Admins can manage users and permissions.
        </p>
      </div>
    );
  }

  return (
    <div className="p-6">
      <PageHeader title="Users & Permissions" subtitle="Manage the team and role-based access">
        <Button className="bg-indigo-600 hover:bg-indigo-700" onClick={() => setAddOpen(true)}>
          <Plus className="mr-1.5 h-4 w-4" /> Add User
        </Button>
      </PageHeader>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <Table>
          <TableHeader>
            <TableRow className="bg-slate-50">
              <TableHead className="text-xs">User</TableHead>
              <TableHead className="text-xs">Contact</TableHead>
              <TableHead className="text-xs">Role</TableHead>
              <TableHead className="text-xs">Status</TableHead>
              <TableHead className="text-xs">Last Login</TableHead>
              <TableHead className="text-xs">Created</TableHead>
              <TableHead className="text-xs text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.isLoading && (
              <TableRow><TableCell colSpan={7} className="py-10 text-center">
                <Loader2 className="mx-auto h-6 w-6 animate-spin text-indigo-600" />
              </TableCell></TableRow>
            )}
            {list.data?.map((u) => (
              <TableRow key={u.id}>
                <TableCell>
                  <span className="flex items-center gap-2.5">
                    <Avatar name={u.name} color={u.avatarColor} />
                    <span className="text-xs font-semibold">{u.name}</span>
                  </span>
                </TableCell>
                <TableCell>
                  <p className="text-xs">{u.email}</p>
                  <p className="text-[11px] text-slate-400">{u.phone ?? "—"}</p>
                </TableCell>
                <TableCell>
                  <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-semibold", ROLE_META[u.role].cls)}>
                    {ROLE_META[u.role].label}
                  </span>
                </TableCell>
                <TableCell>
                  <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-bold uppercase",
                    u.status === "active" ? "bg-green-100 text-green-700" : "bg-slate-200 text-slate-500")}>
                    {u.status}
                  </span>
                </TableCell>
                <TableCell className="text-xs text-slate-500">{timeAgo(u.lastLoginAt)}</TableCell>
                <TableCell className="text-xs text-slate-500">{fmtDate(u.createdAt)}</TableCell>
                <TableCell className="text-right">
                  <Button size="sm" variant="ghost" className="h-7 text-xs"
                    onClick={() => setEdit({ id: u.id, name: u.name, phone: u.phone ?? "", role: u.role, password: "" })}>
                    <Pencil className="mr-1 h-3 w-3" /> Edit
                  </Button>
                  {u.id !== user.id && (
                    <Button size="sm" variant="ghost" className={cn("h-7 text-xs", u.status === "active" && "text-red-600")}
                      onClick={() => toggle.mutate({ id: u.id })}>
                      <Power className="mr-1 h-3 w-3" /> {u.status === "active" ? "Deactivate" : "Activate"}
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {/* Role permission matrix */}
      <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
        <h3 className="mb-3 text-sm font-semibold">Role Permissions</h3>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {(Object.keys(ROLE_META) as RoleKey[]).map((r) => (
            <div key={r} className="rounded-lg border border-slate-200 p-3">
              <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-semibold", ROLE_META[r].cls)}>{ROLE_META[r].label}</span>
              <p className="mt-2 text-[11px] leading-relaxed text-slate-500">{ROLE_DESCRIPTIONS[r]}</p>
            </div>
          ))}
        </div>
        <p className="mt-3 text-[11px] text-slate-400">The permission system is role-driven and extensible — custom roles and granular permissions can be added without changing the data model.</p>
      </div>

      {/* Add user */}
      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add User</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5"><Label>Name</Label>
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
            <div className="space-y-1.5"><Label>Email</Label>
              <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5"><Label>Phone</Label>
                <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></div>
              <div className="space-y-1.5"><Label>Password</Label>
                <Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></div>
            </div>
            <div className="space-y-1.5"><Label>Role</Label>
              <Select value={form.role} onValueChange={(v) => setForm({ ...form, role: v as RoleKey })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(ROLE_META) as RoleKey[]).map((r) => (
                    <SelectItem key={r} value={r}>{ROLE_META[r].label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button disabled={create.isPending} onClick={() => create.mutate(form)}>
              {create.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              Create User
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit user */}
      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Edit User</DialogTitle></DialogHeader>
          {edit && (
            <div className="space-y-3">
              <div className="space-y-1.5"><Label>Name</Label>
                <Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5"><Label>Phone</Label>
                  <Input value={edit.phone} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} /></div>
                <div className="space-y-1.5"><Label>Role</Label>
                  <Select value={edit.role} onValueChange={(v) => setEdit({ ...edit, role: v as RoleKey })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {(Object.keys(ROLE_META) as RoleKey[]).map((r) => (
                        <SelectItem key={r} value={r}>{ROLE_META[r].label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1.5"><Label>Reset password (optional)</Label>
                <Input type="password" placeholder="Leave blank to keep current" value={edit.password}
                  onChange={(e) => setEdit({ ...edit, password: e.target.value })} /></div>
            </div>
          )}
          <DialogFooter>
            <Button disabled={update.isPending}
              onClick={() => edit && update.mutate({ id: edit.id, name: edit.name, phone: edit.phone || undefined, role: edit.role, password: edit.password || undefined })}>
              Save Changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
