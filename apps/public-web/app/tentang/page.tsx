import Link from '../public-link';
import { catalog, type PublicSite } from '../catalog-api';
import { PublicFrame } from '../catalog-components';
import { pageMetadata } from '../page-metadata';
export async function generateMetadata() {
  const { data: s } = await catalog<PublicSite>('site');
  return pageMetadata(s, {
    title: `Tentang | ${s.name}`,
    description: s.about ?? s.tagline ?? `Informasi tentang ${s.name}.`,
    url: new URL('tentang', s.canonical_url).href,
  });
}
export default async function About() {
  const { data: s } = await catalog<PublicSite>('site');
  return (
    <PublicFrame>
      <div className="prose">
        <h1>Tentang {s.name}</h1>
        <p className="lead">
          {s.about ?? s.tagline ?? 'Hubungi toko untuk informasi lebih lanjut.'}
        </p>
        <p className="actions">
          <Link href="/produk" className="button">
            Lihat produk
          </Link>
          <Link href="/lokasi" className="button secondary">
            Lokasi dan jam buka
          </Link>
        </p>
      </div>
    </PublicFrame>
  );
}
