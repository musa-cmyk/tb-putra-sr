import { SalesVoid } from './sales-void';
export default async function Page({ params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  return <SalesVoid orderId={orderId} />;
}
