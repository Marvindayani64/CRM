import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./context";
import { formatTrpcError } from "./lib/trpc-errors";
import type { Role } from "@db/schema";

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
  // Turn Zod issue arrays into a readable sentence — see lib/trpc-errors.ts.
  errorFormatter: formatTrpcError,
});

export const router = t.router;
export const publicProc = t.procedure;
/** Call procedures directly, without HTTP — used by the router tests. */
export const createCallerFactory = t.createCallerFactory;

export const authedProc = t.procedure.use(({ ctx, next }) => {
  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Please sign in" });
  }
  return next({ ctx: { ...ctx, user: ctx.user } });
});

/** Role-gated procedure. Admins always pass. */
export const roleProc = (...roles: Role[]) =>
  authedProc.use(({ ctx, next }) => {
    if (ctx.user.role !== "admin" && !roles.includes(ctx.user.role)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "You don't have permission to perform this action",
      });
    }
    return next();
  });
