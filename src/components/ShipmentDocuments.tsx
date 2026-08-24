import { useState } from "react";
import { ExternalLink, FileText, Loader2, Receipt, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";

/**
 * Shiprocket documents and live tracking for one shipment.
 *
 * The label and invoice PDFs are generated on demand and cached on the shipment
 * — a second click serves the stored URL rather than asking Shiprocket again.
 * Tracking is a mutation, not a query, because refreshing it writes the
 * courier's status back onto the shipment.
 *
 * Every link here is a real Shiprocket URL or absent; nothing is fabricated, so
 * a button simply does not appear until the document exists.
 */

type ShipmentLike = {
  awb: string | null;
  labelUrl: string | null;
  invoiceUrl: string | null;
  manifestUrl: string | null;
  trackingUrl: string | null;
  lastTrackedAt: Date | string | null;
};

type Activity = {
  date: string | null;
  status: string | null;
  activity: string | null;
  location: string | null;
};

export function ShipmentDocuments({
  shipment,
  orderId,
  canAct,
}: {
  shipment: ShipmentLike;
  orderId: number;
  canAct: boolean;
}) {
  const utils = trpc.useUtils();
  const [activities, setActivities] = useState<Activity[] | null>(null);

  const refresh = () => utils.orders.invalidate();

  const label = trpc.orders.label.useMutation({
    onSuccess: (r) => {
      window.open(r.url, "_blank", "noopener");
      refresh();
    },
    onError: (e) => toast.error("Could not get the label", { description: e.message }),
  });

  const invoice = trpc.orders.invoice.useMutation({
    onSuccess: (r) => {
      window.open(r.url, "_blank", "noopener");
      refresh();
    },
    onError: (e) => toast.error("Could not get the invoice", { description: e.message }),
  });

  const track = trpc.orders.track.useMutation({
    onSuccess: (r) => {
      setActivities(r.activities);
      toast.success(r.currentStatus ?? "No courier scan yet", {
        description: r.currentStatus
          ? undefined
          : "The courier has not scanned this parcel yet.",
      });
      refresh();
    },
    onError: (e) => toast.error("Could not refresh tracking", { description: e.message }),
  });

  const hasAwb = Boolean(shipment.awb);

  return (
    <div className="mt-3 space-y-3 border-t border-slate-100 pt-3">
      <div className="flex flex-wrap items-center gap-2">
        {canAct && (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={!hasAwb || label.isPending}
              title={hasAwb ? undefined : "A label needs an AWB first"}
              onClick={() => label.mutate({ orderId })}
            >
              {label.isPending ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <FileText className="mr-1.5 h-3.5 w-3.5" />
              )}
              {shipment.labelUrl ? "Open label" : "Generate label"}
            </Button>

            <Button
              size="sm"
              variant="outline"
              disabled={invoice.isPending}
              onClick={() => invoice.mutate({ orderId })}
            >
              {invoice.isPending ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Receipt className="mr-1.5 h-3.5 w-3.5" />
              )}
              {shipment.invoiceUrl ? "Open invoice" : "Generate invoice"}
            </Button>

            <Button
              size="sm"
              variant="outline"
              disabled={!hasAwb || track.isPending}
              title={hasAwb ? undefined : "Tracking needs an AWB first"}
              onClick={() => track.mutate({ orderId })}
            >
              {track.isPending ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              )}
              Refresh tracking
            </Button>
          </>
        )}

        {shipment.trackingUrl && (
          <a
            href={shipment.trackingUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline"
          >
            Track on Shiprocket <ExternalLink className="h-3 w-3" />
          </a>
        )}
        {shipment.manifestUrl && (
          <a
            href={shipment.manifestUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline"
          >
            Manifest <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </div>

      {activities && activities.length > 0 && (
        <ol className="space-y-1.5 border-l border-slate-200 pl-3 text-[11px]">
          {activities.map((a, i) => (
            <li key={`${a.date}-${i}`} className="text-slate-600">
              <span className="font-medium text-slate-800">{a.status ?? a.activity}</span>
              {a.location && <span> · {a.location}</span>}
              {a.date && <span className="block text-slate-400">{a.date}</span>}
            </li>
          ))}
        </ol>
      )}
      {activities && activities.length === 0 && (
        <p className="text-[11px] text-slate-400">
          The courier has not recorded any scans for this AWB yet.
        </p>
      )}
    </div>
  );
}
