import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, publicProc, authedProc } from "../auth";
import "../queries/connection";
import { Users, toApi } from "@db/models";
import type { User } from "@db/schema";
import { createToken, verifyPassword } from "../session";
import { logActivity } from "../helpers";

export const authRouter = router({
  login: publicProc
    .input(z.object({ email: z.string().email(), password: z.string().min(1) }))
    .mutation(async ({ input }) => {
      const doc = await Users.findOne({ email: input.email.toLowerCase().trim() }).lean();
      const user = doc ? toApi<User>(doc) : null;
      if (!user || !verifyPassword(input.password, user.passwordHash)) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Invalid email or password" });
      }
      if (user.status !== "active") {
        throw new TRPCError({ code: "FORBIDDEN", message: "This account has been deactivated" });
      }
      await Users.updateOne({ _id: user.id }, { $set: { lastLoginAt: new Date() } });
      await logActivity({ user, module: "auth", action: "User login" });
      const { passwordHash: _ph, ...safeUser } = user;
      return { token: createToken(user.id), user: safeUser };
    }),

  me: authedProc.query(({ ctx }) => {
    const { passwordHash: _ph, ...safeUser } = ctx.user;
    return safeUser;
  }),

  logout: authedProc.mutation(async ({ ctx }) => {
    await logActivity({ user: ctx.user, module: "auth", action: "User logout" });
    return { ok: true };
  }),
});
