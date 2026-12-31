import Link from '../public-link';
import { catalog, statusLabel, type PublicSite, type PublicBranch } from '../catalog-api';
import { branchAddress, PublicFrame } from '../catalog-components';
import { openingHours } from '../opening-hours';
import { pageMetadata } from '../page-metadata';
export async function generateMetadata() {
  const { data: s } = await catalog<PublicSite>('site');
  return pageMetadata(s, {
    title: `Lokasi | ${s.name}`,
    description: `Lokasi, kontak dan jam operasional cabang ${s.name} yang ditampilkan untuk pengunjung.`,
    url: new URL('lokasi', s.canonical_url).href,
  });
}
export default async function Locations() {
  const { data: branches } = await catalog<PublicBranch[]>('branches');
  return (
    <PublicFrame>
      <h1>Lokasi dan jam buka</h1>
      {branches.length ? (
        <div className="branch-grid">
          {branches.map((branch) => (
            <section key={branch.code}>
              <h2>{branch.name}</h2>
              <p>{branchAddress(branch)}</p>
              {branch.map_url && (
                <a
                  className="button secondary"
                  href={branch.map_url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Lihat di Maps<span className="sr-only"> (membuka tab baru)</span>
                </a>
              )}
              <dl className="facts">
                <div>
                  <dt>Hari ini</dt>
                  <dd>
                    <strong>{statusLabel[branch.opening_status]}</strong>
                  </dd>
                </div>
                {branch.business_hours &&
                  openingHours(branch.business_hours).map(({ days, time }) => (
                    <div key={days}>
                      <dt>{days}</dt>
                      <dd>{time}</dd>
                    </div>
                  ))}
                {branch.phone && (
                  <div>
                    <dt>Telepon</dt>
                    <dd>
                      <a href={`tel:${branch.phone.replace(/[^+\d]/g, '')}`}>{branch.phone}</a>
                    </dd>
                  </div>
                )}
                {branch.whatsapp && (
                  <div>
                    <dt>WhatsApp</dt>
                    <dd>
                      <a
                        href={`https://wa.me/${branch.whatsapp}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        +{branch.whatsapp}
                        <span className="sr-only"> (membuka WhatsApp)</span>
                      </a>
                    </dd>
                  </div>
                )}
              </dl>
            </section>
          ))}
        </div>
      ) : (
        <div className="empty-state">
          <p>Alamat dan jam buka belum dicantumkan. Tanyakan langsung ke toko.</p>
          <Link href="/kontak" className="button">
            Hubungi toko
          </Link>
        </div>
      )}
    </PublicFrame>
  );
}
