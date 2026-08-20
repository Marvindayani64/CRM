/**
 * Shiprocket integration adapter.
 *
 * Shopify is a *real* integration — see `api/lib/shopify.ts`. Shiprocket is
 * not yet: this module simulates the "create order → assign AWB" sequence so
 * the fulfillment half of the workflow (ship → AWB → manifest → scan) remains
 * exercisable end-to-end. Replace `simulateShiprocketShipment` with a real
 * Shiprocket API call to finish that integration.
 */
import { randomBytes } from "crypto";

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

function rand(min: number, max: number) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

export type ShiprocketResult =
  | {
      ok: true;
      shipmentId: string;
      shiprocketOrderId: string;
      awb: string;
      courier: string;
      trackingUrl: string;
      labelUrl: string;
    }
  | { ok: false; error: string };

/**
 * Simulates the Shiprocket "create order → assign AWB" API sequence.
 * Fails ~12% of the time (courier serviceability / pickup errors) but always
 * succeeds by the 3rd attempt, so the Retry flow is demonstrable.
 */
export function simulateShiprocketShipment(pincode: string, attempt: number): ShiprocketResult {
  if (attempt < 2 && Math.random() < 0.12) {
    const error = pick([
      `Pincode ${pincode} is not serviceable by the selected courier. Please retry.`,
      "Shiprocket pickup location could not be validated. Please retry.",
      "Courier allocation timed out (HTTP 504). Please retry.",
    ]);
    return { ok: false, error };
  }
  const courier = pick(COURIERS);
  const shipmentId = String(rand(80_000_000, 89_999_999));
  const awb = `${courier.slice(0, 2).toUpperCase()}${randomBytes(5).toString("hex").toUpperCase().slice(0, 10)}`;
  return {
    ok: true,
    shipmentId,
    shiprocketOrderId: `SR-${rand(10_000_000, 99_999_999)}`,
    awb,
    courier,
    trackingUrl: `https://shiprocket.co/tracking/${awb}`,
    labelUrl: `https://shiprocket.co/labels/${shipmentId}.pdf`,
  };
}
