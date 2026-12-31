import Link from '../public-link';
import { catalog, statusLabel, type PublicSite } from '../catalog-api';
import { PublicFrame, Inquiry } from '../catalog-components';
import { pageMetadata } from '../page-metadata';
export async function generateMetadata() {
  const { data: s } = await catalog<PublicSite>('site');
  return pageMetadata(s, {
    title: `Kontak | ${s.name}`,
    description: `Kontak ${s.name} untuk informasi produk, harga dan ketersediaan.`,
    url: new URL('kontak', s.canonical_url).href,
  });
}
export default async function Contact() {
  const { data: s } = await catalog<PublicSite>('site');
  return (
    <PublicFrame>
      <div className="prose">
        <h1>Hubungi kami</h1>
        <p className="lead">Sebutkan barang dan jumlahnya. Toko menjawab harga dan stoknya.</p>
        <Inquiry url={s.contact.inquiry_url} />
        <dl className="facts">
          {s.contact.phone && (
            <div>
              <dt>Telepon</dt>
              <dd>
                <a href={`tel:${s.contact.phone.replace(/[^+\d]/g, '')}`}>{s.contact.phone}</a>
              </dd>
            </div>
          )}
          {s.contact.email && (
            <div>
              <dt>Email</dt>
              <dd>
                <a href={`mailto:${s.contact.email}`}>{s.contact.email}</a>
              </dd>
            </div>
          )}
          <div>
            <dt>Alamat dan jam buka</dt>
            <dd>
              {s.opening_status !== 'CONTACT_STORE' && `${statusLabel[s.opening_status]}. `}
              <Link href="/lokasi">Lihat lokasi toko</Link>
            </dd>
          </div>
        </dl>
      </div>
    </PublicFrame>
  );
}
