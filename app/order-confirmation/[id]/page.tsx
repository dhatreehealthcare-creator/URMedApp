import { OrderConfirmationClient } from "../../order-confirmation-client";

export default async function OrderConfirmationPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ placed?: string }>;
}) {
  const { id } = await params;
  const { placed } = await searchParams;
  const numeric = Number(id);
  return <OrderConfirmationClient orderId={Number.isInteger(numeric) && numeric > 0 ? numeric : -1} justPlaced={placed === "1"} />;
}
