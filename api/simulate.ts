/**
 * Demo/seed helpers.
 *
 * The Shiprocket shipment simulator that used to live here is gone: shipments
 * are now created through the real, per-store API client in
 * `api/lib/shiprocket.ts`.
 *
 * What remains is a static courier list and `pick`, used by `db/seed.ts` and as
 * the manifest courier picker's *fallback* only: `manifests.couriers` returns
 * the couriers Shiprocket has actually assigned to shipments, and falls back to
 * this list when there are none yet, so the dropdown is never empty on a fresh
 * database.
 */

export const COURIERS = [
  "Delhivery",
  "BlueDart",
  "XpressBees",
  "Ecom Express",
  "Shadowfax",
];

export function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

