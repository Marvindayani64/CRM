import { PageHeader } from "@/components/Shared";
import OrdersTable from "@/components/OrdersTable";

export default function NewOrders() {
  return (
    <div className="p-6">
      <PageHeader
        title="New Orders"
        subtitle="Unprocessed Shopify orders — validate, assign and ship via Shiprocket"
      />
      <OrdersTable scope="new" />
    </div>
  );
}
