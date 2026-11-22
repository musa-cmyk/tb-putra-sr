import { ReceiptPrint } from './receipt-print';
export default async function Page({ params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  return <ReceiptPrint orderId={orderId} />;
}
