import { PurchasingDetail } from '../../../purchasing/purchasing-workspaces';
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PurchasingDetail kind="suppliers" id={id} />;
}
