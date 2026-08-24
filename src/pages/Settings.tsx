import { Webhook, KeyRound, Bell, ShieldCheck } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { trpc } from "@/providers/trpc";
import { PageHeader } from "@/components/Shared";

export default function Settings() {
  const { user } = useAuth();
  const stores = trpc.stores.list.useQuery();

  return (
    <div className="p-6">
      <PageHeader title="Settings" subtitle="Integrations and system configuration" />

      <div className="grid max-w-4xl gap-4">
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          {/*
            This panel used to advertise three webhook endpoints
            (/api/webhooks/shopify/...) that do not exist — the server mounts
            only /api/trpc/*, so registering them in Shopify produced a 404 on
            every delivery. Sync is pull-based; this now says so.
          */}
          <h3 className="flex items-center gap-2 text-sm font-semibold"><Webhook className="h-4 w-4 text-indigo-600" /> Shopify order sync</h3>
          <p className="mt-1 text-xs text-slate-500">
            Orders are pulled from the Shopify Admin API on demand — press <span className="font-medium">Sync from Shopify</span> on
            New Orders, or <span className="font-medium">Re-sync all</span> in a store's settings. There are no
            webhooks to register: the CRM does not expose any inbound endpoint.
          </p>
          <p className="mt-2 text-xs text-slate-500">
            Each sync reads orders updated since the last successful run, so it is safe to repeat.
          </p>
          <p className="mt-2 text-[11px] text-slate-400">
            Connected stores: {stores.data?.map((s) => s.domain).join(", ") || "—"}
          </p>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><KeyRound className="h-4 w-4 text-indigo-600" /> Shiprocket API</h3>
          <p className="mt-1 text-xs text-slate-500">
            Pressing Ship runs <span className="font-mono">orders/create/adhoc</span> →{" "}
            <span className="font-mono">courier/assign/awb</span> →{" "}
            <span className="font-mono">courier/generate/pickup</span>. Labels, invoices, manifests
            and tracking are generated on demand from the order drawer and the manifest page.
          </p>
          <p className="mt-2 text-xs text-slate-500">
            Credentials are <b>per store</b>, not global: each connected Shopify store ships from its
            own Shiprocket account, configured under <span className="font-medium">Stores → Settings →
            Shiprocket account</span>. Passwords are encrypted at rest and never returned to the browser.
          </p>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><Bell className="h-4 w-4 text-indigo-600" /> Notifications</h3>
          <p className="mt-1 text-xs text-slate-500">
            Team members see toast notifications for shipping failures, manifest scans and assignment changes.
            Email / WhatsApp alerts can be layered on the activity log events.
          </p>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck className="h-4 w-4 text-indigo-600" /> Access Control</h3>
          <p className="mt-1 text-xs text-slate-500">
            Signed in as <b>{user?.name}</b> ({user?.role}). Roles: Admin, Manager, Operations, Viewer.
            Permissions are enforced both in the UI and on every API procedure.
          </p>
        </section>
      </div>
    </div>
  );
}
