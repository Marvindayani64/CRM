import { PageHeader } from "@/components/Shared";
import OrdersTable from "@/components/OrdersTable";

export default function CancelledOrders() {
  return (
    <div className="p-6">
      <PageHeader
        title="Cancelled Orders"
        subtitle="Orders cancelled on Shopify — removed from the active fulfillment workflow"
      />
      <OrdersTable scope="cancelled" />
    </div>
  );
}
