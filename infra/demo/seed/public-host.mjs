// DEMO-PUB-1 (Owner 2026-12-09, 00-governance/DEMO_PUBLIC_CATALOG_ONLINE_2026-12-09.md): registers
// the online demo's public catalog hostname (DEMO_PUBLIC_HOSTNAME, for example
// tbpsr-katalog.vercel.app) as the company's verified PUBLIC primary hostname. It goes through the
// canonical hostname API (PUB-ADM-016 create, audited, idempotent) with the STAGING_SYSTEM method,
// then marks that row verified as bootstrap-tenant does for the OPERATIONS hostname (see below).
// Demo only: production never runs this seed. A rerun finds the verified row and changes nothing.
import { randomUUID } from 'node:crypto';
import { stepKey } from './http.mjs';

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;

export async function seedPublicHostname({
  api,
  admin,
  hostname,
  log,
  db,
  sql,
  company,
  adminUserId,
  security,
}) {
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

  // The same key replays the original create (PUB-ADM-016, audited) instead of adding a second row.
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
  // PUB-ADM-017 verifies only DNS_TXT outside development, and a *.vercel.app name cannot carry
  // the TXT record. Like bootstrap-tenant does for the demo's OPERATIONS hostname, the staging seed
  // marks its own STAGING_SYSTEM row verified, audited, in one transaction. The row must be this
  // company's pending PUBLIC STAGING_SYSTEM row; anything else is left untouched.
  await db.transaction().execute(async (trx) => {
    const updated = await sql`UPDATE company_hostnames SET verification_status='VERIFIED',
        verified_at=now(), verified_by=${adminUserId}::uuid, verification_token_hash=NULL,
        version_no=version_no+1, updated_at=now(), updated_by=${adminUserId}::uuid
      WHERE company_id=${company}::uuid AND id=${created.id}::uuid AND hostname=${name}
        AND site_type='PUBLIC' AND verification_method='STAGING_SYSTEM'
        AND verification_status='PENDING' AND deleted_at IS NULL`.execute(trx);
    if (Number(updated.numAffectedRows ?? 0) !== 1)
      throw new Error(`katalog publik: ${name} tidak dapat diverifikasi`);
    await security.appendAuditLog(trx, {
      companyId: company,
      actorUserId: adminUserId,
      actorType: 'USER',
      action: 'demo.public_hostname.verified',
      entityType: 'company_hostname',
      entityId: created.id,
      requestId: randomUUID(),
      after: { hostname: name, verification_status: 'VERIFIED', seed: 'DEMO_ONLINE' },
    });
  });
  log(`katalog publik: ${name} didaftarkan dan diverifikasi`);
  return { ...created, verification_status: 'VERIFIED' };
}
