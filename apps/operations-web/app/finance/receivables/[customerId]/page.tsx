import { CustomerReceivableLedger } from './customer-ledger';
export default async function Page({ params }: { params: Promise<{ customerId: string }> }) {
  const { customerId } = await params;
  return <CustomerReceivableLedger customerId={customerId} />;
}
