import { SitePublicationWorkspace } from './publication-workspace';

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ supersedes?: string | string[] }>;
}) {
  const query = await searchParams;
  const supersedes =
    typeof query.supersedes === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      query.supersedes,
    )
      ? query.supersedes
      : null;
  return <SitePublicationWorkspace {...(supersedes ? { supersedes } : {})} />;
}
