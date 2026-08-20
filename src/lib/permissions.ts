export type RoleKey = "admin" | "manager" | "operations" | "viewer";

export const ROLE_META: Record<RoleKey, { label: string; cls: string }> = {
  admin: { label: "Admin", cls: "bg-indigo-100 text-indigo-700" },
  manager: { label: "Manager", cls: "bg-pink-100 text-pink-700" },
  operations: { label: "Operations", cls: "bg-emerald-100 text-emerald-700" },
  viewer: { label: "Viewer", cls: "bg-slate-200 text-slate-600" },
};

export const PERMISSIONS = {
  manageUsers: ["admin"],
  manageStores: ["admin", "manager"],
  disableStores: ["admin"],
  shipOrders: ["admin", "manager", "operations"],
  assignOrders: ["admin", "manager"],
  manageManifests: ["admin", "manager", "operations"],
  closeManifests: ["admin", "manager"],
  cancelOrders: ["admin", "manager"],
  comment: ["admin", "manager", "operations"],
  viewLogs: ["admin", "manager"],
  viewReports: ["admin", "manager", "operations", "viewer"],
  manageSettings: ["admin"],
} as const satisfies Record<string, RoleKey[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: RoleKey, perm: Permission): boolean {
  return (PERMISSIONS[perm] as readonly RoleKey[]).includes(role);
}
