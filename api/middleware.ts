import { initTRPC } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./context";
import { formatTrpcError } from "./lib/trpc-errors";

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
  // Turn Zod issue arrays into a readable sentence — see lib/trpc-errors.ts.
  errorFormatter: formatTrpcError,
});

export const createRouter = t.router;
export const publicQuery = t.procedure;
