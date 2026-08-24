import { PageHeader } from "@/components/Shared";
import OrdersTable from "@/components/OrdersTable";

/**
 * Orders that have left the building: scanned into a manifest, or already
 * handed to the courier when that manifest was closed.
 *
 * This is the other half of the split with "Ready to Manifest" — an order is in
 * exactly one of the two, so neither list ever shows work that is already done,
 * and nothing becomes unreachable once it ships.
 */
export default function HandedOver() {
  return (
    <div className="p-6">
      <PageHeader
        title="Handed Over"
        subtitle="Orders scanned into a manifest or already collected by the courier"
      />
      <OrdersTable scope="handed_over" />
    </div>
  );
}
