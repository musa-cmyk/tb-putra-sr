import { EmployeeMetadataPage } from '../../employee-metadata-editor';
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <EmployeeMetadataPage id={id} />;
}
