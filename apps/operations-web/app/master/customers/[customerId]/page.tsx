import { CustomerWorkspace } from '../customer-workspace';
export default async function CustomerPage({
  params,
}: {
  params: Promise<{ customerId: string }>;
}) {
  const { customerId } = await params;
  return <CustomerWorkspace id={customerId} />;
}
