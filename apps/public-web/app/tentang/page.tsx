import { catalog, type PublicSite } from '../catalog-api';
import { PublicFrame } from '../catalog-components';
export async function generateMetadata() {
  const { data: s } = await catalog<PublicSite>('site');
  return {
    title: `Tentang | ${s.name}`,
    description: s.about ?? s.tagline ?? `Informasi tentang ${s.name}.`,
    alternates: { canonical: new URL('tentang', s.canonical_url).href },
  };
}
export default async function About() {
  const { data: s } = await catalog<PublicSite>('site');
  return (
    <PublicFrame>
      <div className="prose">
        <p className="eyebrow">Kenali toko kami</p>
        <h1>Tentang {s.name}</h1>
        <div className="info-panel">
          <p>{s.about ?? s.tagline ?? 'Hubungi toko untuk informasi lebih lanjut.'}</p>
        </div>
      </div>
    </PublicFrame>
  );
}
