// DEMO-PUB-1 (Owner 2026-12-09, 00-governance/DEMO_PUBLIC_CATALOG_ONLINE_2026-12-09.md): registers
// the online demo's public catalog hostname (DEMO_PUBLIC_HOSTNAME, for example
// tbpsr-katalog.vercel.app) as the company's verified PUBLIC primary hostname. It goes through the
// canonical hostname API (PUB-ADM-016 create, PUB-ADM-017 verify; audited, idempotent) with the
// STAGING_SYSTEM method, which the API refuses outside staging. Demo only: production never runs
// this seed. A rerun replays the same create/verify keys and changes nothing.
import { stepKey } from './http.mjs';

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;

export async function seedPublicHostname({ api, admin, hostname, log }) {
  if (!hostname) {
    log('katalog publik: DEMO_PUBLIC_HOSTNAME tidak diisi, dilewati');
    return null;
  }
  const name = hostname.trim().toLowerCase();
  if (!HOSTNAME.test(name)) throw new Error('DEMO_PUBLIC_HOSTNAME bukan nama host yang sah');

  const existing = (await api.get(admin(), '/api/v1/publication/hostnames')) ?? [];
  const found = existing.find((row) => row.hostname === name);
  if (found && found.site_type !== 'PUBLIC')
    throw new Error(`katalog publik: ${name} sudah dipakai sebagai alamat ${found.site_type}`);
  if (found?.verification_status === 'VERIFIED' && found.active) {
    log(`katalog publik: ${name} sudah terdaftar`);
    return found;
  }
  if (found && found.verification_status === 'REVOKED')
    throw new Error(`katalog publik: ${name} pernah dicabut; daftarkan nama lain`);

  // The same key replays the original create and returns its verification token again.
  const created = await api.post(
    admin(),
    '/api/v1/publication/hostnames',
    {
      hostname: name,
      site_type: 'PUBLIC',
      hostname_type: 'PRIMARY',
      verification_method: 'STAGING_SYSTEM',
    },
    { key: stepKey('public-hostname', name) },
  );
  const verified = await api.post(
    admin(),
    `/api/v1/publication/hostnames/${created.id}/verify`,
    { verification_token: created.verification_token, expected_version: found?.version_no ?? 1 },
    { key: stepKey('public-hostname-verify', name) },
  );
  log(`katalog publik: ${name} didaftarkan dan diverifikasi`);
  return verified;
}
