import { useState } from "react";
import { Plus, Loader2, Store as StoreIcon, Pencil, Power } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/providers/trpc";
import { useAuth } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { inr, timeAgo } from "@/lib/format";
import { PageHeader } from "@/components/Shared";
import { ShiprocketSettings } from "@/components/ShiprocketSettings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";

const COLOR_CHOICES = ["#e11d48", "#7c3aed", "#0891b2", "#059669", "#d97706", "#4f46e5", "#db2777", "#475569"];

export default function Stores() {
  const { user } = useAuth();
  const utils = trpc.useUtils();
  const list = trpc.stores.list.useQuery();
  const [addOpen, setAddOpen] = useState(false);
  const [editStore, setEditStore] = useState<
    { id: number; name: string; logoColor: string; apiKeyMasked: string | null } | null
  >(null);
  const [editToken, setEditToken] = useState("");
  const [toggleStore, setToggleStore] = useState<{ id: number; name: string; status: string } | null>(null);

  // Add form
  const [name, setName] = useState("");
  const [domain, setDomain] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [color, setColor] = useState(COLOR_CHOICES[0]);

  /**
   * Clear the connect form. Called when the dialog opens and when it closes, so
   * a half-finished or failed attempt never leaves a stale domain or token
   * sitting in the fields next time it is opened.
   */
  const resetAddForm = () => {
    setName("");
    setDomain("");
    setAccessToken("");
    setColor(COLOR_CHOICES[0]);
  };

  const invalidate = () => { list.refetch(); utils.dashboard.invalidate(); };

  const create = trpc.stores.create.useMutation({
    onSuccess: (store) => {
      toast.success(`Connected to ${store?.shopName ?? store?.domain}`, {
        description: "Verified with the Shopify Admin API.",
      });
      setAddOpen(false); resetAddForm();
      invalidate();
    },
    onError: (e) => toast.error("Could not connect store", { description: e.message }),
  });
  const update = trpc.stores.update.useMutation({
    onSuccess: (r) => {
      toast.success(r.reauthenticated ? "Token replaced and verified" : "Store updated");
      setEditStore(null); setEditToken("");
      invalidate();
    },
    onError: (e) => toast.error("Update failed", { description: e.message }),
  });
  const toggle = trpc.stores.toggleStatus.useMutation({
    onSuccess: (r) => { toast.success(`Store ${r.status}`); setToggleStore(null); invalidate(); },
    onError: (e) => { toast.error("Could not enable store", { description: e.message }); setToggleStore(null); invalidate(); },
  });

  return (
    <div className="p-6">
      <PageHeader title="Shopify Stores" subtitle="Connect and manage stores — add unlimited stores as the business grows">
        {user && can(user.role, "manageStores") && (
          <Button className="bg-indigo-600 hover:bg-indigo-700" onClick={() => { resetAddForm(); setAddOpen(true); }}>
            <Plus className="mr-1.5 h-4 w-4" /> Add Shopify Store
          </Button>
        )}
      </PageHeader>

      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        {list.data?.map((s) => (
          <div key={s.id} className={cn("rounded-xl border bg-white p-5", s.status === "disabled" ? "border-slate-200 opacity-70" : "border-slate-200")}>
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-3">
                <span className="flex h-11 w-11 items-center justify-center rounded-xl text-sm font-bold text-white" style={{ backgroundColor: s.logoColor }}>
                  {s.name.split(" ").map((w) => w[0]).slice(0, 2).join("")}
                </span>
                <div>
                  <p className="text-sm font-bold">{s.name}</p>
                  <p className="text-[11px] text-slate-500">{s.domain}</p>
                  {s.shopName && s.shopName !== s.name && (
                    <p className="text-[11px] text-slate-400">Shopify: {s.shopName}</p>
                  )}
                </div>
              </div>
              <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-bold uppercase",
                s.status === "connected" ? "bg-green-100 text-green-700"
                : s.status === "error" ? "bg-red-100 text-red-700"
                : "bg-slate-200 text-slate-500")}>
                {s.status}
              </span>
            </div>

            <div className="mt-4 grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg bg-slate-50 p-2">
                <p className="text-lg font-bold">{s.totalOrders}</p>
                <p className="text-[10px] text-slate-500">Total Orders</p>
              </div>
              <div className="rounded-lg bg-slate-50 p-2">
                <p className="text-lg font-bold">{s.todayOrders}</p>
                <p className="text-[10px] text-slate-500">Today</p>
              </div>
              <div className="rounded-lg bg-slate-50 p-2">
                <p className="text-lg font-bold">{inr(s.revenue)}</p>
                <p className="text-[10px] text-slate-500">Revenue</p>
              </div>
            </div>

            <p className="mt-3 text-[11px] text-slate-400">
              Token {s.apiKeyMasked ?? "—"} · Last sync {timeAgo(s.lastSyncAt)}
            </p>
            {s.lastSyncError && (
              <p className="mt-1 rounded-md bg-red-50 px-2 py-1 text-[11px] text-red-600">
                Last sync failed: {s.lastSyncError}
              </p>
            )}

            <div className="mt-3 flex flex-wrap gap-1.5">
              {user && can(user.role, "manageStores") && (
                <Button size="sm" variant="outline" className="h-8 text-xs"
                  onClick={() => {
                    setEditToken("");
                    setEditStore({ id: s.id, name: s.name, logoColor: s.logoColor, apiKeyMasked: s.apiKeyMasked ?? null });
                  }}>
                  <Pencil className="mr-1 h-3.5 w-3.5" /> Settings
                </Button>
              )}
              {user && can(user.role, "disableStores") && (
                <Button size="sm" variant="outline" className={cn("h-8 text-xs", s.status === "connected" && "text-red-600")}
                  onClick={() => setToggleStore({ id: s.id, name: s.name, status: s.status })}>
                  <Power className="mr-1 h-3.5 w-3.5" /> {s.status === "connected" ? "Disable" : "Enable"}
                </Button>
              )}
            </div>
          </div>
        ))}
        {list.data?.length === 0 && (
          <div className="col-span-full rounded-xl border border-dashed border-slate-300 p-12 text-center text-sm text-slate-400">
            <StoreIcon className="mx-auto mb-2 h-8 w-8 text-slate-300" />
            No stores connected yet.
          </div>
        )}
      </div>

      {/* Add store */}
      <Dialog open={addOpen} onOpenChange={(open) => { setAddOpen(open); if (!open) resetAddForm(); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Connect Shopify Store</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>Store name</Label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Ethnic Elegance"
                name="crm-store-label"
                autoComplete="off"
              />
            </div>
            <div className="space-y-1.5">
              <Label>Shopify domain</Label>
              {/*
                Chrome treats "text field followed by password field" as a login
                form and autofills both, painting saved values over inputs React
                has already cleared. `autoComplete="off"` alone is ignored, so
                the field is also given a non-credential name and the password
                manager opt-out attributes.
              */}
              <Input
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                placeholder="your-store.myshopify.com"
                name="crm-shop-domain"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                data-1p-ignore
                data-lpignore="true"
              />
              <p className="text-[11px] text-slate-400">The permanent .myshopify.com domain of the store.</p>
            </div>
            <div className="space-y-1.5">
              <Label>Admin API access token</Label>
              <Input
                value={accessToken}
                onChange={(e) => setAccessToken(e.target.value)}
                placeholder="shpat_…"
                type="password"
                name="crm-shop-token"
                /* Chrome ignores "off" on password inputs but honours this. */
                autoComplete="new-password"
                spellCheck={false}
                data-1p-ignore
                data-lpignore="true"
              />
              <p className="text-[11px] text-slate-400">
                Encrypted on the server with AES-256-GCM and never sent back to the browser —
                only the last 4 characters are shown. Needs the <span className="font-mono">read_orders</span> scope.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label>Store color</Label>
              <div className="flex gap-2">
                {COLOR_CHOICES.map((c) => (
                  <button key={c} onClick={() => setColor(c)}
                    className={cn("h-7 w-7 rounded-full border-2", color === c ? "border-slate-800" : "border-transparent")}
                    style={{ backgroundColor: c }} />
                ))}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button
              disabled={create.isPending || !name.trim() || !domain.trim() || !accessToken.trim()}
              onClick={() => create.mutate({ name, domain, accessToken, logoColor: color })}
            >
              {create.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              {create.isPending ? "Verifying with Shopify…" : "Connect Store"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit store */}
      <Dialog open={!!editStore} onOpenChange={(o) => !o && setEditStore(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Store Settings</DialogTitle></DialogHeader>
          {editStore && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label>Store name</Label>
                <Input value={editStore.name} onChange={(e) => setEditStore({ ...editStore, name: e.target.value })} />
              </div>
              {/*
                The token is optional for a store that already has one: blank
                means "keep the saved token", and the mutation below sends
                `undefined` rather than an empty string so it is never
                overwritten. A store with no saved token has nothing to keep, so
                there the field is required — matching `stores.update`.
              */}
              <div className="space-y-1.5">
                <Label>
                  {editStore.apiKeyMasked
                    ? "Replace Admin API token (optional)"
                    : "Admin API token (required)"}
                </Label>
                <Input
                  value={editToken}
                  onChange={(e) => setEditToken(e.target.value)}
                  placeholder={editStore.apiKeyMasked
                    ? "shpat_… — leave blank to keep the current token"
                    : "shpat_…"}
                  type="password"
                  name="crm-shop-token-replace"
                  autoComplete="new-password"
                  spellCheck={false}
                  data-1p-ignore
                  data-lpignore="true"
                />
                <p className="text-[11px] text-slate-400">
                  {editStore.apiKeyMasked
                    ? "Use this after rotating or revoking a token. It is verified with Shopify before being saved."
                    : "This store has no token saved, so Shopify operations are unavailable until you add one. It is verified with Shopify before being saved."}
                </p>
              </div>
              <div className="space-y-1.5">
                <Label>Store color</Label>
                <div className="flex gap-2">
                  {COLOR_CHOICES.map((c) => (
                    <button key={c} onClick={() => setEditStore({ ...editStore, logoColor: c })}
                      className={cn("h-7 w-7 rounded-full border-2", editStore.logoColor === c ? "border-slate-800" : "border-transparent")}
                      style={{ backgroundColor: c }} />
                  ))}
                </div>
              </div>

              {/* This store's own Shiprocket account — see ShiprocketSettings. */}
              <ShiprocketSettings storeId={editStore.id} />
            </div>
          )}
          <DialogFooter>
            <Button
              disabled={update.isPending || (!editStore?.apiKeyMasked && !editToken.trim())}
              onClick={() => editStore && update.mutate({
                id: editStore.id,
                name: editStore.name,
                logoColor: editStore.logoColor,
                accessToken: editToken.trim() ? editToken.trim() : undefined,
              })}>
              {update.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              Save Changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Disable confirm */}
      <AlertDialog open={!!toggleStore} onOpenChange={(o) => !o && setToggleStore(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{toggleStore?.status === "connected" ? "Disable" : "Enable"} {toggleStore?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {toggleStore?.status === "connected"
                ? "Order syncing will stop for this store. Existing orders remain accessible."
                : "Order syncing will resume for this store."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => toggleStore && toggle.mutate({ id: toggleStore.id })}>
              Confirm
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
