import { PageHeader } from "@/components/Shared";
import OrdersTable from "@/components/OrdersTable";

/**
 * Shipped orders still waiting to be scanned into a manifest.
 *
 * Scanning one moves it out of this list and into Handed Over, so this page is
 * a worklist: everything on it still needs doing.
 */
export default function FulfilledOrders() {
  return (
    <div className="p-6">
      <PageHeader
        title="Ready to Manifest"
        subtitle="Shipped orders with an AWB, waiting to be scanned into a courier manifest"
      />
      <OrdersTable scope="fulfilled" />
    </div>
  );
}
