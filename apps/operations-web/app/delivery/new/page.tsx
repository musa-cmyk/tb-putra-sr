import { DeliveryCreateView } from '../delivery-orders';
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ order?: string | string[] }>;
}) {
  const { order } = await searchParams;
  return <DeliveryCreateView orderId={typeof order === 'string' ? order : ''} />;
}
