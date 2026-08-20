import { PageHeader } from "@/components/Shared";
import OrdersTable from "@/components/OrdersTable";

export default function FulfilledOrders() {
  return (
    <div className="p-6">
      <PageHeader
        title="Fulfilled Orders"
        subtitle="Shipped orders from all stores — track courier, manifest and scan status"
      />
      <OrdersTable scope="fulfilled" />
    </div>
  );
}
