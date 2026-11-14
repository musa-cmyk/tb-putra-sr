import { DeliveryDetailView } from './delivery-detail';
export default async function Page({ params }: { params: Promise<{ deliveryId: string }> }) {
  const { deliveryId } = await params;
  return <DeliveryDetailView id={deliveryId} />;
}
