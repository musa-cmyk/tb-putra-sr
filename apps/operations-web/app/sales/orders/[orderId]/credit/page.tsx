import { SalesCredit } from './sales-credit';
export default async function Page({ params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  return <SalesCredit orderId={orderId} />;
}
