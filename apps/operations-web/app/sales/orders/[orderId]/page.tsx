import { SalesDetail } from '../sales-workspace';
export default async function Page({ params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  return <SalesDetail id={orderId} />;
}
