import { useState } from "react";
import { Loader2, AlertTriangle, Check } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { inr } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Optional courier choice for an order about to be shipped.
 *
 * The quote is fetched lazily — only once the operator opens the panel — because
 * `courier/serviceability/` is a live Shiprocket call per order, and most orders
 * ship on Shiprocket's own recommendation without anyone looking.
 *
 * Leaving this alone means `orders.ship` sends no `courier_id` and Shiprocket
 * picks. Nothing here books anything: selecting a courier only decides what the
 * Ship button will ask for.
 */
export function CourierPicker({
  orderId,
  value,
  onChange,
  disabled,
}: {
  orderId: number;
  value: string | undefined;
  onChange: (courierId: string | undefined) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const quote = trpc.orders.couriers.useQuery(
    { orderId },
    // One live call per open; a serviceability failure is informative, not
    // something to hammer Shiprocket over.
    { enabled: open, retry: false, refetchOnWindowFocus: false },
  );

  if (!open) {
    return (
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        Choose courier
      </Button>
    );
  }

  return (
    <div className="w-full space-y-2 rounded-lg border border-slate-200 p-3">
      <div className="flex items-center justify-between">
        <p className="text-xs font-semibold">Courier</p>
        <button className="text-[11px] text-slate-400 hover:underline" onClick={() => setOpen(false)}>
          Hide
        </button>
      </div>

      {quote.isLoading && (
        <p className="flex items-center gap-1.5 text-xs text-slate-400">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Asking Shiprocket…
        </p>
      )}

      {quote.isError && (
        <p className="flex items-start gap-1.5 text-xs text-amber-700">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {quote.error.message}
        </p>
      )}

      {quote.data && (
        <div className="space-y-1">
          <CourierRow
            label="Shiprocket's choice"
            hint="Let Shiprocket pick the best courier for this route"
            selected={value === undefined}
            onSelect={() => onChange(undefined)}
          />
          {quote.data.couriers.map((c) => (
            <CourierRow
              key={c.courierId}
              label={c.courierName}
              hint={[
                c.rate !== null ? inr(c.rate) : null,
                c.etd ?? (c.estimatedDeliveryDays ? `${c.estimatedDeliveryDays} days` : null),
                c.recommended ? "Recommended" : null,
              ]
                .filter(Boolean)
                .join(" · ")}
              selected={value === c.courierId}
              onSelect={() => onChange(c.courierId)}
            />
          ))}
          {quote.data.couriers.length === 0 && (
            <p className="text-xs text-amber-700">
              No courier serves this pincode for the configured package. Shipping will fail until
              one does.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function CourierRow({
  label,
  hint,
  selected,
  onSelect,
}: {
  label: string;
  hint: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      onClick={onSelect}
      className={cn(
        "flex w-full items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-left text-xs",
        selected ? "border-indigo-500 bg-indigo-50" : "border-slate-200 hover:bg-slate-50",
      )}
    >
      <span className="min-w-0">
        <span className="block truncate font-medium">{label}</span>
        {hint && <span className="block truncate text-[11px] text-slate-500">{hint}</span>}
      </span>
      {selected && <Check className="h-3.5 w-3.5 shrink-0 text-indigo-600" />}
    </button>
  );
}
