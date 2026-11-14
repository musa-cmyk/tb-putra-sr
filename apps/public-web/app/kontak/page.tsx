import { catalog, type PublicSite } from '../catalog-api';
import { PublicFrame, Inquiry } from '../catalog-components';
export async function generateMetadata() {
  const { data: s } = await catalog<PublicSite>('site');
  return {
    title: `Kontak | ${s.name}`,
    description: `Kontak ${s.name} untuk informasi produk, harga dan ketersediaan.`,
    alternates: { canonical: new URL('kontak', s.canonical_url).href },
  };
}
export default async function Contact() {
  const { data: s } = await catalog<PublicSite>('site');
  return (
    <PublicFrame>
      <div className="prose">
        <p className="eyebrow">Bicara dengan toko</p>
        <h1>Hubungi kami</h1>
        <div className="info-panel">
          <h2>{s.name}</h2>
          <p>Hubungi toko untuk informasi produk, harga, ketersediaan, dan kebutuhan Anda.</p>
          {s.contact.phone && (
            <p>
              Telepon:{' '}
              <a href={`tel:${s.contact.phone.replace(/[^+\d]/g, '')}`}>{s.contact.phone}</a>
            </p>
          )}
          {s.contact.email && (
            <p>
              Email: <a href={`mailto:${s.contact.email}`}>{s.contact.email}</a>
            </p>
          )}
          <Inquiry url={s.contact.inquiry_url} />
        </div>
      </div>
    </PublicFrame>
  );
}
