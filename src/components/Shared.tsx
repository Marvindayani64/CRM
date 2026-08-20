import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { STATUS_META, PAYMENT_META, type OrderStatusKey } from "@/lib/format";
import { cn } from "@/lib/utils";

export function StatusBadge({ status }: { status: string }) {
  const meta = STATUS_META[status as OrderStatusKey] ?? { label: status, cls: "bg-slate-100 text-slate-600 border-slate-200" };
  return (
    <Badge variant="outline" className={cn("whitespace-nowrap border font-medium", meta.cls)}>
      {meta.label}
    </Badge>
  );
}

export function PaymentBadge({ status }: { status: string }) {
  const meta = PAYMENT_META[status] ?? { label: status, cls: "bg-slate-100 text-slate-600 border-slate-200" };
  return (
    <Badge variant="outline" className={cn("whitespace-nowrap border font-medium", meta.cls)}>
      {meta.label}
    </Badge>
  );
}

export function StoreChip({ name, color }: { name: string; color: string }) {
  const initials = name.split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span className="flex h-5 w-5 items-center justify-center rounded text-[9px] font-bold text-white" style={{ backgroundColor: color }}>
        {initials}
      </span>
      <span className="text-xs font-medium text-slate-700">{name}</span>
    </span>
  );
}

export function PageHeader({ title, subtitle, children }: { title: string; subtitle?: string; children?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-bold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {children && <div className="flex items-center gap-2">{children}</div>}
    </div>
  );
}

export function MiniBadge({ label, tone }: { label: string; tone: "ok" | "warn" | "muted" }) {
  const cls =
    tone === "ok" ? "bg-green-100 text-green-700 border-green-200"
    : tone === "warn" ? "bg-amber-100 text-amber-700 border-amber-200"
    : "bg-slate-100 text-slate-500 border-slate-200";
  return (
    <Badge variant="outline" className={cn("whitespace-nowrap border text-[11px] font-medium", cls)}>
      {label}
    </Badge>
  );
}
