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
          <h3 className="flex items-center gap-2 text-sm font-semibold"><Webhook className="h-4 w-4 text-indigo-600" /> Shopify Webhooks</h3>
          <p className="mt-1 text-xs text-slate-500">
            Order create / update / cancel webhooks keep the CRM in sync automatically. Register these endpoints in each store's Shopify admin:
          </p>
          <div className="mt-3 space-y-1.5 font-mono text-[11px] text-slate-600">
            <p className="rounded bg-slate-50 px-3 py-2">POST /api/webhooks/shopify/orders-create</p>
            <p className="rounded bg-slate-50 px-3 py-2">POST /api/webhooks/shopify/orders-cancelled</p>
            <p className="rounded bg-slate-50 px-3 py-2">POST /api/webhooks/shopify/fulfillments-update</p>
          </div>
          <p className="mt-2 text-[11px] text-slate-400">
            Connected stores: {stores.data?.map((s) => s.domain).join(", ") || "—"}
          </p>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><KeyRound className="h-4 w-4 text-indigo-600" /> Shiprocket API</h3>
          <p className="mt-1 text-xs text-slate-500">
            Shipment creation, AWB assignment, courier selection and label generation run through the Shiprocket API
            (<span className="font-mono">POST /v1/external/orders/create/adhoc</span> → <span className="font-mono">/courier/assign/awb</span>).
            The integration adapter is isolated in <span className="font-mono">api/simulate.ts</span> — swap in live credentials to go to production.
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
