import { DeliveryPrintView } from './delivery-print';
export default async function Page({ params }: { params: Promise<{ deliveryId: string }> }) {
  const { deliveryId } = await params;
  return <DeliveryPrintView id={deliveryId} />;
}
