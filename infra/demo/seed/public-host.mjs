// DEMO-PUB-1 (Owner 2026-12-09, 00-governance/DEMO_PUBLIC_CATALOG_ONLINE_2026-12-09.md): registers
// the online demo's public catalog hostname (DEMO_PUBLIC_HOSTNAME, for example
// tbpsr-katalog.vercel.app) as the company's verified PUBLIC primary hostname. It goes through the
// canonical hostname API (PUB-ADM-016 create, audited, idempotent) with the STAGING_SYSTEM method,
// then marks that row verified as bootstrap-tenant does for the OPERATIONS hostname (see below).
// Demo only: production never runs this seed. A rerun finds the verified row and changes nothing.
import { randomUUID } from 'node:crypto';
import { stepKey } from './http.mjs';

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;

export async function seedPublicHostname(ctx) {
  if (!ctx.hostname) {
    ctx.log('katalog publik: DEMO_PUBLIC_HOSTNAME tidak diisi, dilewati');
    return null;
  }
  return seedStagingHostname({
    ...ctx,
    siteType: 'PUBLIC',
    hostnameType: 'PRIMARY',
    label: 'katalog publik',
    envName: 'DEMO_PUBLIC_HOSTNAME',
    keyPrefix: 'public-hostname',
  });
}

// DEMO-RESET-1: the demo's extra OPERATIONS address (tbpsr-demo.vercel.app) is registered the
// same way, so the Vercel demo keeps working after a reset of the demo database.
export async function seedOperationsHostnames(ctx) {
  const names = (ctx.hostnames ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const rows = [];
  for (const hostname of names)
    rows.push(
      await seedStagingHostname({
        ...ctx,
        hostname,
        siteType: 'OPERATIONS',
        hostnameType: 'STAGING',
        label: 'alamat aplikasi',
        envName: 'DEMO_OPERATIONS_HOSTNAMES',
        keyPrefix: 'operations-hostname',
      }),
    );
  return rows;
}

async function seedStagingHostname({
  api,
  admin,
  hostname,
  log,
  db,
  sql,
  company,
  adminUserId,
  security,
  siteType,
  hostnameType,
  label,
  envName,
  keyPrefix,
}) {
  const name = hostname.trim().toLowerCase();
  if (!HOSTNAME.test(name)) throw new Error(`${envName} bukan nama host yang sah`);

  const existing = (await api.get(admin(), '/api/v1/publication/hostnames')) ?? [];
  const found = existing.find((row) => row.hostname === name);
  if (found && found.site_type !== siteType)
    throw new Error(`${label}: ${name} sudah dipakai sebagai alamat ${found.site_type}`);
  if (found?.verification_status === 'VERIFIED' && found.active) {
    log(`${label}: ${name} sudah terdaftar`);
    return found;
  }
  if (found && found.verification_status === 'REVOKED')
    throw new Error(`${label}: ${name} pernah dicabut; daftarkan nama lain`);

  // The same key replays the original create (PUB-ADM-016, audited) instead of adding a second row.
  const created = await api.post(
    admin(),
    '/api/v1/publication/hostnames',
    {
      hostname: name,
      site_type: siteType,
      hostname_type: hostnameType,
      verification_method: 'STAGING_SYSTEM',
    },
    { key: stepKey(keyPrefix, name) },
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
        AND site_type=${siteType} AND verification_method='STAGING_SYSTEM'
        AND verification_status='PENDING' AND deleted_at IS NULL`.execute(trx);
    if (Number(updated.numAffectedRows ?? 0) !== 1)
      throw new Error(`${label}: ${name} tidak dapat diverifikasi`);
    await security.appendAuditLog(trx, {
      companyId: company,
      actorUserId: adminUserId,
      actorType: 'USER',
      action:
        siteType === 'PUBLIC'
          ? 'demo.public_hostname.verified'
          : 'demo.operations_hostname.verified',
      entityType: 'company_hostname',
      entityId: created.id,
      requestId: randomUUID(),
      after: { hostname: name, verification_status: 'VERIFIED', seed: 'DEMO_ONLINE' },
    });
  });
  log(`${label}: ${name} didaftarkan dan diverifikasi`);
  return { ...created, verification_status: 'VERIFIED' };
}
