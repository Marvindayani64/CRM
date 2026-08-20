import { createContext, useContext, type ReactNode } from "react";
import { trpc } from "@/providers/trpc";
import type { RoleKey } from "./permissions";

export type SessionUser = {
  id: number;
  name: string;
  email: string;
  role: RoleKey;
  avatarColor: string;
};

type AuthCtx = {
  user: SessionUser | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => void;
};

const Ctx = createContext<AuthCtx>({
  user: null,
  loading: true,
  login: async () => {},
  logout: () => {},
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const hasToken = !!localStorage.getItem("crm_token");
  const me = trpc.auth.me.useQuery(undefined, {
    enabled: hasToken,
    retry: false,
    staleTime: 60_000,
  });
  const loginMutation = trpc.auth.login.useMutation();
  const utils = trpc.useUtils();

  const login = async (email: string, password: string) => {
    const res = await loginMutation.mutateAsync({ email, password });
    localStorage.setItem("crm_token", res.token);
    await utils.invalidate();
  };

  const logout = () => {
    // Fire-and-forget logout log, then clear the local session.
    if (localStorage.getItem("crm_token")) {
      fetch("/api/trpc/auth.logout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${localStorage.getItem("crm_token")}`,
        },
        body: JSON.stringify({ json: null }),
      }).catch(() => {});
    }
    localStorage.removeItem("crm_token");
    window.location.href = "/login";
  };

  const user = (me.data as SessionUser | undefined) ?? null;
  return (
    <Ctx.Provider value={{ user, loading: hasToken && me.isLoading, login, logout }}>
      {children}
    </Ctx.Provider>
  );
}

export const useAuth = () => useContext(Ctx);
