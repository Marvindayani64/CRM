import "./queries/connection";
import { ActivityLogs } from "@db/models";
import type { User } from "@db/schema";

export type LogInput = {
  user?: User | null;
  orderId?: number | null;
  storeId?: number | null;
  module: string;
  action: string;
  prevValue?: string | null;
  newValue?: string | null;
  details?: string | null;
};

/** Immutable audit log entry. */
export async function logActivity(input: LogInput) {
  await ActivityLogs.create({
    orderId: input.orderId ?? null,
    userId: input.user?.id ?? null,
    userName: input.user?.name ?? "System",
    userRole: input.user?.role ?? "system",
    storeId: input.storeId ?? null,
    module: input.module,
    action: input.action,
    prevValue: input.prevValue ?? null,
    newValue: input.newValue ?? null,
    details: input.details ?? null,
  });
}
