import { catalog, statusLabel, type PublicSite, type PublicBranch } from '../catalog-api';
import { PublicFrame } from '../catalog-components';
const labels: Record<string, string> = {
  MONDAY: 'Senin',
  TUESDAY: 'Selasa',
  WEDNESDAY: 'Rabu',
  THURSDAY: 'Kamis',
  FRIDAY: 'Jumat',
  SATURDAY: 'Sabtu',
  SUNDAY: 'Minggu',
};
export async function generateMetadata() {
  const { data: s } = await catalog<PublicSite>('site');
  return {
    title: `Lokasi | ${s.name}`,
    description: `Lokasi, kontak dan jam operasional cabang ${s.name} yang ditampilkan untuk pengunjung.`,
    alternates: { canonical: new URL('lokasi', s.canonical_url).href },
  };
}
export default async function Locations() {
  const { data: branches } = await catalog<PublicBranch[]>('branches');
  return (
    <PublicFrame>
      <p className="eyebrow">Kunjungi toko</p>
      <h1>Lokasi dan jam buka</h1>
      {branches.length ? (
        <div className="branch-grid">
          {branches.map((branch) => (
            <section className="branch-card" key={branch.code}>
              <h2>{branch.name}</h2>
              <p>{Object.values(branch.address).filter(Boolean).join(', ')}</p>
              {branch.map_url && (
                <p>
                  <a href={branch.map_url} target="_blank" rel="noopener noreferrer">
                    Lihat lokasi di Maps<span className="sr-only"> (membuka tab baru)</span>
                  </a>
                </p>
              )}
              <p>
                <strong>{statusLabel[branch.opening_status]}</strong>
              </p>
              {branch.phone && (
                <p>
                  Telepon: <a href={`tel:${branch.phone.replace(/[^+\d]/g, '')}`}>{branch.phone}</a>
                </p>
              )}
              {branch.business_hours && (
                <>
                  <p>Zona waktu: {branch.business_hours.timezone}</p>
                  <ul>
                    {Object.entries(branch.business_hours.weekly).map(([day, intervals]) => (
                      <li key={day}>
                        {labels[day]}:{' '}
                        {intervals.length
                          ? intervals.map((i) => `${i.open}–${i.close}`).join(', ')
                          : 'Tutup'}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          ))}
        </div>
      ) : (
        <p className="empty-state">Hubungi toko untuk informasi lokasi dan jadwal.</p>
      )}
    </PublicFrame>
  );
}
