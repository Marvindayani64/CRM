import { createRouter, publicQuery } from "./middleware";
import { authRouter } from "./routers/authRouter";
import { storeRouter } from "./routers/storeRouter";
import { orderRouter } from "./routers/orderRouter";
import { manifestRouter } from "./routers/manifestRouter";
import {
  commentRouter,
  userRouter,
  logRouter,
  dashboardRouter,
  customerRouter,
  reportRouter,
} from "./routers/miscRouters";

export const appRouter = createRouter({
  ping: publicQuery.query(() => ({ ok: true, ts: Date.now() })),
  auth: authRouter,
  stores: storeRouter,
  orders: orderRouter,
  manifests: manifestRouter,
  comments: commentRouter,
  users: userRouter,
  logs: logRouter,
  dashboard: dashboardRouter,
  customers: customerRouter,
  reports: reportRouter,
});

export type AppRouter = typeof appRouter;
