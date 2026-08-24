import { NavLink, Outlet, useNavigate } from "react-router";
import {
  LayoutDashboard, PackagePlus, PackageCheck, Truck, ScanBarcode, XCircle,
  Store, Users, BarChart3, UserCog, ScrollText, Settings, LogOut, ShoppingBag,
} from "lucide-react";
import { useAuth } from "@/lib/auth";
import { can, ROLE_META, type Permission } from "@/lib/permissions";
import { cn } from "@/lib/utils";

const NAV: Array<{ to: string; label: string; icon: typeof LayoutDashboard; perm?: Permission; end?: boolean }> = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard },
  { to: "/orders/new", label: "New Orders", icon: PackagePlus },
  { to: "/orders/fulfilled", label: "Ready to Manifest", icon: PackageCheck },
  { to: "/manifest", label: "Manifest", icon: ScanBarcode, perm: "manageManifests" },
  { to: "/orders/handed-over", label: "Handed Over", icon: Truck },
  { to: "/orders/cancelled", label: "Cancelled Orders", icon: XCircle },
  { to: "/stores", label: "Shopify Stores", icon: Store },
  { to: "/customers", label: "Customers", icon: Users },
  { to: "/reports", label: "Reports", icon: BarChart3, perm: "viewReports" },
  { to: "/users", label: "Users & Permissions", icon: UserCog, perm: "manageUsers" },
  { to: "/activity", label: "Activity Logs", icon: ScrollText, perm: "viewLogs" },
  { to: "/settings", label: "Settings", icon: Settings },
];

function Avatar({ name, color, size = "h-8 w-8 text-xs" }: { name: string; color: string; size?: string }) {
  const initials = name.split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  return (
    <span className={cn("inline-flex items-center justify-center rounded-full font-semibold text-white", size)}
      style={{ backgroundColor: color }}>
      {initials}
    </span>
  );
}

export { Avatar };

export default function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  if (!user) return null;

  return (
    <div className="flex h-screen bg-slate-100 text-slate-900">
      {/* Sidebar */}
      <aside className="flex w-60 flex-col border-r border-slate-200 bg-white">
        <div className="flex items-center gap-2.5 border-b border-slate-100 px-5 py-4">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-600 text-white">
            <ShoppingBag className="h-5 w-5" />
          </span>
          <div>
            <p className="text-sm font-bold leading-tight">SalwarCRM</p>
            <p className="text-[11px] text-slate-500">Order Operations</p>
          </div>
        </div>
        <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 py-3">
          {NAV.filter((n) => !n.perm || can(user.role, n.perm)).map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.end ?? n.to === "/"}
              className={({ isActive }) =>
                cn(
                  "flex items-center gap-3 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors",
                  isActive
                    ? "bg-indigo-50 text-indigo-700"
                    : "text-slate-600 hover:bg-slate-50 hover:text-slate-900",
                )
              }
            >
              <n.icon className="h-4 w-4 shrink-0" />
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="border-t border-slate-100 p-3">
          <div className="flex items-center gap-2.5 rounded-lg px-2 py-1.5">
            <Avatar name={user.name} color={user.avatarColor} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-semibold">{user.name}</p>
              <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-semibold", ROLE_META[user.role].cls)}>
                {ROLE_META[user.role].label}
              </span>
            </div>
            <button
              onClick={() => { logout(); navigate("/login"); }}
              title="Sign out"
              className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main */}
      <main className="flex-1 overflow-y-auto">
        <Outlet />
      </main>
    </div>
  );
}
