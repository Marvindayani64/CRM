import { useState } from "react";
import { Loader2, Truck, CheckCircle2, AlertTriangle, Unplug, MapPin } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/providers/trpc";
import { fmtDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/**
 * The Shiprocket account for one store, inside Store Settings.
 *
 * Connecting takes an API email and password and nothing else: the pickup
 * address the store ships from is read back from that Shiprocket account once
 * the login succeeds, so a nickname that exists in no account can never be
 * saved. Where the account has several pickup addresses, the picker below
 * switches between them — still without anything being retyped.
 *
 * Each store ships from its own Shiprocket account, so this panel is always
 * scoped to a single `storeId`. Credentials only ever travel *inwards*: the
 * saved email comes back masked and the password is never returned at all, so
 * the fields start empty and there is nothing here that could display it.
 *
 * "Save Changes" on the surrounding dialog does not touch any of this —
 * connecting and disconnecting Shiprocket are their own actions, so saving
 * Shopify settings can never overwrite or erase the Shiprocket account.
 */
export function ShiprocketSettings({ storeId }: { storeId: number }) {
  const utils = trpc.useUtils();
  const config = trpc.shiprocket.byStore.useQuery({ storeId });

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [editing, setEditing] = useState(false);
  const [choosingPickup, setChoosingPickup] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const reset = () => {
    setEmail("");
    setPassword("");
    setEditing(false);
  };

  const refresh = () => utils.shiprocket.byStore.invalidate({ storeId });

  const save = trpc.shiprocket.save.useMutation({
    onSuccess: (res) => {
      toast.success("Shiprocket account connected", {
        description: res
          ? `Verified with Shiprocket · shipping from "${res.pickupLocation}".`
          : "Verified with Shiprocket before saving.",
      });
      reset();
      refresh();
    },
    onError: (e) => toast.error("Could not connect Shiprocket", { description: e.message }),
  });

  const test = trpc.shiprocket.test.useMutation({
    onSuccess: () => {
      toast.success("Shiprocket credentials are working");
      refresh();
    },
    onError: (e) => toast.error("Shiprocket check failed", { description: e.message }),
  });

  const setPickup = trpc.shiprocket.setPickup.useMutation({
    onSuccess: (res) => {
      toast.success(`Now shipping from "${res?.pickupLocation}"`);
      setChoosingPickup(false);
      refresh();
    },
    onError: (e) => toast.error("Could not change the pickup address", { description: e.message }),
  });

  const remove = trpc.shiprocket.remove.useMutation({
    onSuccess: () => {
      toast.success("Shiprocket disconnected from this store");
      setConfirmDisconnect(false);
      refresh();
    },
    onError: (e) => {
      toast.error(e.message);
      setConfirmDisconnect(false);
    },
  });

  const existing = config.data;
  const showForm = editing || !existing;

  /*
   * The account's pickup addresses come from Shiprocket, not from our database,
   * so they are only fetched when the picker is actually opened — a settings
   * dialog should not make a live API call just by being opened.
   */
  const pickupAddresses = trpc.shiprocket.pickupAddresses.useQuery(
    { storeId },
    { enabled: choosingPickup && Boolean(existing) },
  );

  return (
    <div className="space-y-3 rounded-lg border border-slate-200 p-3">
      <div className="flex items-center justify-between">
        <h4 className="flex items-center gap-1.5 text-sm font-semibold">
          <Truck className="h-4 w-4 text-indigo-600" /> Shiprocket account
        </h4>
        {existing && !editing && (
          <Button size="sm" variant="outline" disabled={test.isPending}
            onClick={() => test.mutate({ storeId })}>
            {test.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
            Test connection
          </Button>
        )}
      </div>

      {config.isLoading && <p className="text-xs text-slate-400">Loading…</p>}

      {existing && !editing && (
        <div className="space-y-2 text-xs">
          <dl className="space-y-1.5 text-slate-700">
            <div className="flex gap-2">
              <dt className="w-28 shrink-0 text-slate-400">Status</dt>
              <dd className={existing.status === "active" ? "flex items-center gap-1 font-medium text-emerald-600" : "font-medium text-amber-600"}>
                {existing.status === "active" ? (
                  <>Connected <CheckCircle2 className="h-3.5 w-3.5" /></>
                ) : (
                  "Disabled"
                )}
              </dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-28 shrink-0 text-slate-400">API email</dt>
              {/* Masked server-side; the password is never returned at all. */}
              <dd className="font-mono">{existing.emailMasked}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-28 shrink-0 text-slate-400">Ships from</dt>
              <dd className="flex flex-wrap items-center gap-1.5">
                <span>{existing.pickupLocation}</span>
                {existing.pickupPincode && (
                  <span className="text-slate-400">· {existing.pickupPincode}</span>
                )}
                {!choosingPickup && (
                  <button type="button" className="text-indigo-600 hover:underline"
                    onClick={() => setChoosingPickup(true)}>
                    Change
                  </button>
                )}
              </dd>
            </div>
          </dl>

          {choosingPickup && (
            <div className="space-y-1.5 rounded-md bg-slate-50 p-2">
              <p className="flex items-center gap-1 text-[11px] text-slate-500">
                <MapPin className="h-3.5 w-3.5" />
                Pickup addresses on this Shiprocket account.
              </p>
              {pickupAddresses.isLoading && (
                <p className="flex items-center gap-1.5 text-[11px] text-slate-400">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Reading them from Shiprocket…
                </p>
              )}
              {pickupAddresses.error && (
                <p className="text-[11px] text-rose-600">{pickupAddresses.error.message}</p>
              )}
              {pickupAddresses.data?.length === 0 && (
                <p className="text-[11px] text-slate-500">
                  This account has no pickup address. Add one in Shiprocket under
                  Settings → Company → Pickup Addresses.
                </p>
              )}
              <div className="space-y-1">
                {pickupAddresses.data?.map((a) => {
                  const current = a.nickname === existing.pickupLocation;
                  return (
                    <button key={a.nickname} type="button" disabled={setPickup.isPending || current}
                      onClick={() => setPickup.mutate({ storeId, pickupLocation: a.nickname })}
                      className={`flex w-full items-start justify-between gap-2 rounded-md border p-2 text-left ${
                        current
                          ? "border-indigo-300 bg-indigo-50"
                          : "border-slate-200 bg-white hover:border-indigo-300"
                      }`}>
                      <span>
                        <span className="font-medium">{a.nickname}</span>
                        {a.primary && (
                          <span className="ml-1.5 text-[10px] uppercase text-slate-400">primary</span>
                        )}
                        <span className="block text-[11px] text-slate-500">
                          {[a.address, a.city, a.state, a.pincode].filter(Boolean).join(", ") || "—"}
                        </span>
                      </span>
                      <span className="shrink-0 text-[11px] text-indigo-600">
                        {current ? "Current" : setPickup.isPending ? "…" : "Use this"}
                      </span>
                    </button>
                  );
                })}
              </div>
              <Button size="sm" variant="ghost" onClick={() => setChoosingPickup(false)}>
                Done
              </Button>
            </div>
          )}

          {existing.lastVerifiedAt && (
            <p className="text-[11px] text-slate-400">
              Last verified {fmtDateTime(existing.lastVerifiedAt)}
            </p>
          )}
          {existing.lastError && (
            <p className="flex items-start gap-1 text-rose-600">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {existing.lastError}
            </p>
          )}

          {confirmDisconnect ? (
            <div className="space-y-1.5 rounded-md bg-rose-50 p-2">
              <p className="text-[11px] text-rose-700">
                Orders from this store cannot be shipped until a Shiprocket account is connected
                again. Shipments already created keep their Shiprocket ids.
              </p>
              <div className="flex gap-2">
                <Button size="sm" variant="destructive" disabled={remove.isPending}
                  onClick={() => remove.mutate({ storeId })}>
                  {remove.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                  Confirm disconnect
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmDisconnect(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex gap-2 pt-1">
              <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                Reconnect Shiprocket
              </Button>
              <Button size="sm" variant="outline" className="text-rose-600"
                onClick={() => setConfirmDisconnect(true)}>
                <Unplug className="mr-1 h-3.5 w-3.5" /> Disconnect Shiprocket
              </Button>
            </div>
          )}
        </div>
      )}

      {showForm && (
        <div className="space-y-2">
          <p className="text-[11px] text-slate-400">
            Credentials for the Shiprocket account this store ships from. Create an API user under
            Settings → API → Configure; do not use your main panel login. They are verified with
            Shiprocket before being saved, and are never sent back to the browser.
          </p>
          <div className="space-y-1.5">
            <Label>API email</Label>
            <Input value={email} onChange={(e) => setEmail(e.target.value)}
              placeholder="api-user@example.com" name="crm-sr-user"
              autoComplete="off" spellCheck={false} data-1p-ignore data-lpignore="true" />
          </div>
          <div className="space-y-1.5">
            <Label>API password</Label>
            <Input value={password} onChange={(e) => setPassword(e.target.value)}
              type="password" name="crm-sr-secret"
              autoComplete="new-password" data-1p-ignore data-lpignore="true" />
          </div>
          <p className="text-[11px] text-slate-400">
            The pickup address comes from the account itself — nothing to type. This store keeps
            shipping from{" "}
            {existing ? `"${existing.pickupLocation}"` : "the account's primary pickup address"},
            and you can change it afterwards.
          </p>
          <div className="flex gap-2 pt-1">
            <Button size="sm" disabled={save.isPending}
              onClick={() => save.mutate({ storeId, email: email.trim(), password })}>
              {save.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              {existing ? "Reconnect Shiprocket" : "Connect Shiprocket"}
            </Button>
            {existing && (
              <Button size="sm" variant="ghost" onClick={reset}>Cancel</Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
