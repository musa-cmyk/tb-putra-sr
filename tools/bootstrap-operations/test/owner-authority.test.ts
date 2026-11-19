import type { Database } from '@tbpsr/database';
import { createTestDatabase } from '@tbpsr/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrapTenant } from '../../bootstrap-tenant/src/bootstrap.js';
import { bootstrapOwnerAuthority, OWNER_ROLE_CODE } from '../src/owner-authority.js';

// SETUP-03 (Owner decision 2026-11-19, DEMO-B3c): the store Owner holds every work permission.
const tenantConfig = {
  appEnv: 'test',
  password: {
    pepperId: 'owner-authority-test-v1',
    pepper: 'owner-authority-test-pepper-is-long-enough',
  },
} as const;
const config = { appEnv: 'test' } as const;

async function tenant(db: Database, code: string) {
  const username = `${code.toLowerCase()}-owner`;
  const seeded = await bootstrapTenant(db, tenantConfig, {
    companyCode: code,
    companyName: `${code} Company`,
    administratorUsername: username,
    administratorEmail: `${username}@example.test`,
    administratorPassword: 'owner-authority-test-password',
    operationsHostname: `${code.toLowerCase().replaceAll('_', '-')}.example.test`,
  });
  return { ...seeded, username, code };
}

describe('SETUP-03 Pemilik toko memegang semua izin kerja', () => {
  let db: Database;
  let close: () => Promise<void>;
  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
  }, 60_000);
  afterAll(async () => close());

  const grants = (companyId: string, roleId: string) =>
    sql<{ code: string; effect: string }>`SELECT p.code,rp.effect FROM role_permissions rp
      JOIN permissions p ON p.id=rp.permission_id
      WHERE rp.company_id=${companyId} AND rp.role_id=${roleId} ORDER BY p.code`.execute(db);

  it('memberi peran BUSINESS_OWNER berisi seluruh katalog kepada admin bawaan', async () => {
    const t = await tenant(db, 'OWN_A');
    const result = await bootstrapOwnerAuthority(db, config, {
      companyCode: t.code,
      actorUsername: t.username,
    });
    const catalog = Number(
      (await sql<{ n: number }>`SELECT count(*)::int AS n FROM permissions`.execute(db)).rows[0]!.n,
    );
    expect(result).toMatchObject({
      company_id: t.company_id,
      role_created: true,
      assigned: true,
      permissions_added: catalog,
    });
    const rows = (await grants(t.company_id, result.role_id)).rows;
    expect(rows).toHaveLength(catalog);
    expect(rows.every((row) => row.effect === 'ALLOW')).toBe(true);
    for (const code of ['sales.order.create', 'master.product.update', 'approval.action.create'])
      expect(rows.map((row) => row.code)).toContain(code);
    const role = (
      await sql<{ system_role: boolean; code: string }>`SELECT system_role,code FROM roles
        WHERE id=${result.role_id}`.execute(db)
    ).rows[0];
    expect(role).toEqual({ system_role: true, code: OWNER_ROLE_CODE });
    const evidence = await sql<{ n: number }>`SELECT count(*)::int AS n FROM audit_logs
      WHERE company_id=${t.company_id} AND action='bootstrap.owner_authority.granted'`.execute(db);
    expect(evidence.rows[0]!.n).toBe(1);
  });

  it('tidak mengubah apa pun saat dijalankan ulang dan menambah izin baru dari katalog', async () => {
    const t = await tenant(db, 'OWN_B');
    const first = await bootstrapOwnerAuthority(db, config, {
      companyCode: t.code,
      actorUsername: t.username,
    });
    const again = await bootstrapOwnerAuthority(db, config, {
      companyCode: t.code,
      actorUsername: t.username,
    });
    expect(again).toMatchObject({
      role_id: first.role_id,
      role_created: false,
      assigned: false,
      permissions_added: 0,
    });
    // A permission added to the catalog later (e.g. by a new migration) is granted on the next run.
    await sql`INSERT INTO permissions(id,code,module,action,description)
      VALUES(gen_random_uuid(),'test.owner_authority.new','test.owner_authority','new','Uji izin baru')`.execute(
      db,
    );
    const later = await bootstrapOwnerAuthority(db, config, {
      companyCode: t.code,
      actorUsername: t.username,
    });
    expect(later.permissions_added).toBe(1);
    const evidence = await sql<{ n: number }>`SELECT count(*)::int AS n FROM audit_logs
      WHERE company_id=${t.company_id} AND action='bootstrap.owner_authority.granted'`.execute(db);
    expect(evidence.rows[0]!.n).toBe(2);
  });

  it('menghormati DENY yang sengaja dipasang pada peran Pemilik', async () => {
    const t = await tenant(db, 'OWN_C');
    const first = await bootstrapOwnerAuthority(db, config, {
      companyCode: t.code,
      actorUsername: t.username,
    });
    await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${t.company_id}
      AND role_id=${first.role_id}
      AND permission_id=(SELECT id FROM permissions WHERE code='sales.order.create')`.execute(db);
    await bootstrapOwnerAuthority(db, config, { companyCode: t.code, actorUsername: t.username });
    const row = (await grants(t.company_id, first.role_id)).rows.find(
      (r) => r.code === 'sales.order.create',
    );
    expect(row?.effect).toBe('DENY');
  });

  it('mengakhiri sesi aktif Pemilik saat izinnya berubah', async () => {
    const t = await tenant(db, 'OWN_D');
    const owner = (
      await sql<{ id: string }>`SELECT id FROM users WHERE company_id=${t.company_id}
        AND username=${t.username}`.execute(db)
    ).rows[0]!.id;
    await sql`INSERT INTO user_sessions(id,company_id,user_id,client_type,auth_time,last_seen_at,idle_expires_at,absolute_expires_at,csrf_token_hash,created_by)
      VALUES(gen_random_uuid(),${t.company_id},${owner},'OPERATIONS_WEB',now(),now(),now()+interval '1 hour',now()+interval '2 hours',${'0'.repeat(64)},${owner})`.execute(
      db,
    );
    await bootstrapOwnerAuthority(db, config, { companyCode: t.code, actorUsername: t.username });
    const sessions = await sql<{ status: string }>`SELECT status FROM user_sessions
      WHERE company_id=${t.company_id} AND user_id=${owner}`.execute(db);
    expect(sessions.rows.map((row) => row.status)).toEqual(['REVOKED']);
  });

  it('menolak pengguna yang bukan SYSTEM_ADMIN dan menolak di production', async () => {
    const t = await tenant(db, 'OWN_E');
    await expect(
      bootstrapOwnerAuthority(db, config, { companyCode: t.code, actorUsername: 'nobody' }),
    ).rejects.toThrow(/SYSTEM_ADMIN/);
    await expect(
      bootstrapOwnerAuthority(
        db,
        { appEnv: 'production' },
        {
          companyCode: t.code,
          actorUsername: t.username,
        },
      ),
    ).rejects.toThrow(/not approved/);
  });
});
