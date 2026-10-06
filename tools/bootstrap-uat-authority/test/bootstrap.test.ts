import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { loadApiConfig } from '@tbpsr/config';
import type { Database, JsonValue } from '@tbpsr/database';
import { createTestDatabase } from '@tbpsr/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../../../apps/api/src/modules/audit/audit.service.js';
import { AuthService } from '../../../apps/api/src/modules/authentication/auth.service.js';
import { AuthRateLimiter } from '../../../apps/api/src/modules/authentication/auth-rate-limiter.service.js';
import { IdempotencyService } from '../../../apps/api/src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../../apps/api/src/modules/identity-access/access-policy.service.js';
import { IamAdministrationService } from '../../../apps/api/src/modules/identity-access/iam-administration.service.js';
import { OutboxService } from '../../../apps/api/src/modules/outbox/outbox.service.js';
import {
  bootstrapTenant,
  F0A_BOOTSTRAP_PERMISSIONS,
} from '../../bootstrap-tenant/src/bootstrap.js';
import { bootstrapUatAuthority, F1A_UAT_PERMISSIONS } from '../src/bootstrap.js';
import { loadUatAuthorityConfig } from '../src/config.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const apiConfig = loadApiConfig({
  NODE_ENV: 'test',
  APP_ENV: 'test',
  DATABASE_URL: 'postgresql://test:test@localhost/test',
  API_ALLOWED_ORIGINS: 'https://ops.test',
  TRUSTED_PROXY_CIDRS: '127.0.0.1/32',
  JWT_ISSUER: 'https://api.test',
  JWT_AUDIENCE: 'tbpsr-uat-test',
  JWT_PRIVATE_KEY_PEM: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  JWT_PUBLIC_KEY_PEM: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  TOKEN_HMAC_KEY_ID: 'uat-test',
  TOKEN_HMAC_KEY_BASE64: Buffer.alloc(32, 11).toString('base64'),
  ENCRYPTION_KEY_ID: 'uat-test',
  ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 22).toString('base64'),
  PASSWORD_PEPPER_ID: 'uat-test',
  PASSWORD_PEPPER: 'uat-test-only-pepper-over-24-characters',
});
const development = { appEnv: 'development' };
const password = 'uat-test-only-password';
const action = 'bootstrap.uat_authority.reconciled';

function stringValue(value: JsonValue | undefined): string {
  if (typeof value !== 'string') throw new Error('Expected string response');
  return value;
}

describe('LOCAL-PRE-UAT-F1A / DEC-F0A-OWNER-01/02 business authority bootstrap', () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
  }, 60_000);
  afterAll(async () => close?.());

  async function tenant() {
    const suffix = randomUUID().slice(0, 8).toUpperCase();
    const input = { companyCode: `UAT_${suffix}`, administratorUsername: `admin-${suffix}` };
    const seeded = await bootstrapTenant(db, apiConfig, {
      companyCode: input.companyCode,
      companyName: 'UAT Test Company',
      administratorUsername: input.administratorUsername,
      administratorEmail: null,
      administratorPassword: password,
      operationsHostname: `uat-${suffix.toLowerCase()}.test`,
    });
    return { ...seeded, input };
  }

  async function emptyRole(companyId: string, userId: string) {
    const id = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,system_role,created_by) VALUES (${id},${companyId},'MASTER_DATA_ADMIN','Master Data Administrator',false,${userId})`.execute(
      db,
    );
    return id;
  }

  async function permissions(companyId: string, roleId: string) {
    return (
      await sql<{ code: string; effect: string }>`
      SELECT p.code,rp.effect FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id
      WHERE rp.company_id=${companyId} AND rp.role_id=${roleId} ORDER BY p.code
    `.execute(db)
    ).rows;
  }

  async function footprint(companyId: string) {
    return (
      await sql<{
        roles: number;
        permissions: number;
        assignments: number;
        audits: number;
        events: number;
        keys: number;
      }>`
      SELECT (SELECT count(*)::int FROM roles WHERE company_id=${companyId}) AS roles,
        (SELECT count(*)::int FROM role_permissions WHERE company_id=${companyId}) AS permissions,
        (SELECT count(*)::int FROM user_roles WHERE company_id=${companyId}) AS assignments,
        (SELECT count(*)::int FROM audit_logs WHERE company_id=${companyId}) AS audits,
        (SELECT count(*)::int FROM outbox_events WHERE company_id=${companyId}) AS events,
        (SELECT count(*)::int FROM idempotency_keys WHERE company_id=${companyId}) AS keys
    `.execute(db)
    ).rows[0];
  }

  async function systemAuthority(companyId: string) {
    return (
      await sql<{
        role: JsonValue;
        permissions: JsonValue;
        assignments: JsonValue;
        scopes: JsonValue;
      }>`
      SELECT to_jsonb(r) AS role,
        (SELECT jsonb_agg(to_jsonb(rp) ORDER BY rp.permission_id) FROM role_permissions rp WHERE rp.company_id=r.company_id AND rp.role_id=r.id) AS permissions,
        (SELECT jsonb_agg(to_jsonb(ur) ORDER BY ur.effective_from) FROM user_roles ur WHERE ur.company_id=r.company_id AND ur.role_id=r.id) AS assignments,
        (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.scope_type,s.scope_id,s.effect) FROM user_scopes s WHERE s.company_id=r.company_id) AS scopes
      FROM roles r WHERE r.company_id=${companyId} AND r.code='SYSTEM_ADMIN'
    `.execute(db)
    ).rows[0];
  }

  function services() {
    const audit = new AuditService();
    const outbox = new OutboxService();
    const idempotency = new IdempotencyService();
    const access = new AccessPolicyService(db);
    return {
      auth: new AuthService(
        db,
        apiConfig,
        audit,
        idempotency,
        outbox,
        new AuthRateLimiter(apiConfig),
      ),
      access,
      iam: new IamAdministrationService(db, access, audit, idempotency, outbox),
    };
  }

  it('creates exactly 24 ALLOW permissions and one assignment without changing SYSTEM_ADMIN or scope', async () => {
    const seeded = await tenant();
    const before = await systemAuthority(seeded.company_id);
    const result = await bootstrapUatAuthority(db, development, seeded.input);
    expect(result).toMatchObject({
      company_id: seeded.company_id,
      administrator_user_id: seeded.administrator_user_id,
      replayed: false,
      reauthentication_required: true,
    });
    expect(F1A_UAT_PERMISSIONS).toHaveLength(24);
    expect(await permissions(seeded.company_id, result.role_id)).toEqual(
      F1A_UAT_PERMISSIONS.map((code) => ({ code, effect: 'ALLOW' })),
    );
    expect(await systemAuthority(seeded.company_id)).toEqual(before);
    const actor = {
      companyId: seeded.company_id,
      userId: seeded.administrator_user_id,
      sessionId: randomUUID(),
      securityEpoch: 1,
      requestId: randomUUID(),
    };
    expect(await services().access.permissions(actor)).toEqual(
      [...F0A_BOOTSTRAP_PERMISSIONS, ...F1A_UAT_PERMISSIONS].sort(),
    );
    expect(await services().access.hasCompanyScope(actor)).toBe(true);
  });

  it('adopts the exact manually created empty non-system role, retaining its identity', async () => {
    const seeded = await tenant();
    const roleId = await emptyRole(seeded.company_id, seeded.administrator_user_id);
    const result = await bootstrapUatAuthority(db, development, seeded.input);
    expect(result.role_id).toBe(roleId);
    expect(await permissions(seeded.company_id, roleId)).toEqual(
      F1A_UAT_PERMISSIONS.map((code) => ({ code, effect: 'ALLOW' })),
    );
    const role = await sql<{
      system_role: boolean;
      version_no: number;
    }>`SELECT system_role,version_no FROM roles WHERE id=${roleId}`.execute(db);
    expect(role.rows[0]).toEqual({ system_role: false, version_no: 2 });
  });

  it('reconciles the complete set, removing extra permissions and replacing DENY entries', async () => {
    const seeded = await tenant();
    const roleId = await emptyRole(seeded.company_id, seeded.administrator_user_id);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${seeded.company_id},${roleId},id,CASE WHEN code='audit.read' THEN 'ALLOW' ELSE 'DENY' END,${seeded.administrator_user_id} FROM permissions WHERE code IN ('audit.read','master.product.read')`.execute(
      db,
    );
    await bootstrapUatAuthority(db, development, seeded.input);
    expect(await permissions(seeded.company_id, roleId)).toEqual(
      F1A_UAT_PERMISSIONS.map((code) => ({ code, effect: 'ALLOW' })),
    );
  });

  it('replays deterministically with one audit/outbox record and no duplicate assignment', async () => {
    const seeded = await tenant();
    const result = await bootstrapUatAuthority(db, development, seeded.input);
    const before = await footprint(seeded.company_id);
    expect(await bootstrapUatAuthority(db, development, seeded.input)).toEqual({
      ...result,
      replayed: true,
    });
    expect(await footprint(seeded.company_id)).toEqual(before);
    const evidence = await sql<{
      audits: number;
      events: number;
      assignments: number;
      payload: Record<string, JsonValue>;
    }>`
      SELECT (SELECT count(*)::int FROM audit_logs WHERE company_id=${seeded.company_id} AND action=${action}) AS audits,
        (SELECT count(*)::int FROM outbox_events WHERE company_id=${seeded.company_id} AND event_type=${action}) AS events,
        (SELECT count(*)::int FROM user_roles WHERE company_id=${seeded.company_id} AND role_id=${result.role_id}) AS assignments,
        (SELECT payload_json FROM outbox_events WHERE company_id=${seeded.company_id} AND event_type=${action}) AS payload
    `.execute(db);
    expect(evidence.rows[0]).toMatchObject({
      audits: 1,
      events: 1,
      assignments: 1,
      payload: {
        seed_class: 'BUSINESS_UAT_SEED',
        environment: 'LOCAL_PRE_UAT',
        role_code: 'MASTER_DATA_ADMIN',
        permissions: [...F1A_UAT_PERMISSIONS],
      },
    });
    expect(JSON.stringify(evidence.rows[0]?.payload)).not.toMatch(/password|secret|csrf|bearer/i);
  });

  it.each(['name', 'system_role', 'inactive', 'deleted', 'code'])(
    'fails closed for conflicting role %s without partial effects',
    async (conflict) => {
      const seeded = await tenant();
      const roleId = await emptyRole(seeded.company_id, seeded.administrator_user_id);
      if (conflict === 'name')
        await sql`UPDATE roles SET name='Conflicting role' WHERE id=${roleId}`.execute(db);
      if (conflict === 'system_role')
        await sql`UPDATE roles SET system_role=true WHERE id=${roleId}`.execute(db);
      if (conflict === 'inactive')
        await sql`UPDATE roles SET active=false WHERE id=${roleId}`.execute(db);
      if (conflict === 'deleted')
        await sql`UPDATE roles SET deleted_at=now() WHERE id=${roleId}`.execute(db);
      if (conflict === 'code')
        await sql`UPDATE roles SET code='master_data_admin' WHERE id=${roleId}`.execute(db);
      const before = await footprint(seeded.company_id);
      await expect(bootstrapUatAuthority(db, development, seeded.input)).rejects.toThrow(
        'Conflicting MASTER_DATA_ADMIN',
      );
      expect(await footprint(seeded.company_id)).toEqual(before);
    },
  );

  it('rejects a missing canonical permission before writing any authority or evidence', async () => {
    const seeded = await tenant();
    await emptyRole(seeded.company_id, seeded.administrator_user_id);
    const before = await footprint(seeded.company_id);
    await sql`UPDATE permissions SET code='uat.test.missing.permission' WHERE code='master.brand.create'`.execute(
      db,
    );
    try {
      await expect(bootstrapUatAuthority(db, development, seeded.input)).rejects.toThrow(
        'catalog is incomplete',
      );
      expect(await footprint(seeded.company_id)).toEqual(before);
    } finally {
      await sql`UPDATE permissions SET code='master.brand.create' WHERE code='uat.test.missing.permission'`.execute(
        db,
      );
    }
  });

  it('reuses a current open-ended assignment and preserves expired assignment history', async () => {
    const seeded = await tenant();
    const roleId = await emptyRole(seeded.company_id, seeded.administrator_user_id);
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,effective_to,created_by) VALUES (${seeded.company_id},${seeded.administrator_user_id},${roleId},now()-interval '2 days',now()-interval '1 day',${seeded.administrator_user_id}),(${seeded.company_id},${seeded.administrator_user_id},${roleId},now()-interval '1 hour',NULL,${seeded.administrator_user_id})`.execute(
      db,
    );
    await bootstrapUatAuthority(db, development, seeded.input);
    await bootstrapUatAuthority(db, development, seeded.input);
    const assignments = await sql<{
      total: number;
      current: number;
    }>`SELECT count(*)::int AS total,count(*) FILTER (WHERE effective_from<=now() AND (effective_to IS NULL OR effective_to>now()))::int AS current FROM user_roles WHERE company_id=${seeded.company_id} AND user_id=${seeded.administrator_user_id} AND role_id=${roleId}`.execute(
      db,
    );
    expect(assignments.rows[0]).toEqual({ total: 2, current: 1 });
    await expect(
      sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES (${seeded.company_id},${seeded.administrator_user_id},${roleId},now(),${seeded.administrator_user_id})`.execute(
        db,
      ),
    ).rejects.toThrow('must not overlap');
  });

  it.each(['future', 'finite'])(
    'rejects a conflicting %s assignment without extending its authority',
    async (kind) => {
      const seeded = await tenant();
      const roleId = await emptyRole(seeded.company_id, seeded.administrator_user_id);
      const from =
        kind === 'future' ? new Date(Date.now() + 86_400_000) : new Date(Date.now() - 3_600_000);
      const to = kind === 'finite' ? new Date(Date.now() + 86_400_000) : null;
      await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,effective_to,created_by) VALUES (${seeded.company_id},${seeded.administrator_user_id},${roleId},${from},${to},${seeded.administrator_user_id})`.execute(
        db,
      );
      const before = await footprint(seeded.company_id);
      await expect(bootstrapUatAuthority(db, development, seeded.input)).rejects.toThrow(
        'Conflicting current or future',
      );
      expect(await footprint(seeded.company_id)).toEqual(before);
    },
  );

  it.each(['production', 'staging', 'test', ''])(
    'rejects APP_ENV=%s before accessing the database',
    async (appEnv) => {
      const transaction = vi.spyOn(db, 'transaction');
      try {
        await expect(
          bootstrapUatAuthority(
            db,
            { appEnv },
            { companyCode: 'NONE', administratorUsername: 'NONE' },
          ),
        ).rejects.toThrow('APP_ENV=development');
        expect(transaction).not.toHaveBeenCalled();
        expect(() => loadUatAuthorityConfig({ APP_ENV: appEnv })).toThrow('APP_ENV=development');
      } finally {
        transaction.mockRestore();
      }
    },
  );

  it('requires an explicit development environment and reuses only approved non-secret identity inputs', () => {
    expect(() => loadUatAuthorityConfig({})).toThrow('APP_ENV=development');
    expect(() =>
      loadUatAuthorityConfig({
        APP_ENV: 'development',
        DATABASE_URL: 'postgresql://test:test@remote.example.test/test',
        BOOTSTRAP_COMPANY_CODE: 'LOCAL',
        BOOTSTRAP_ADMIN_USERNAME: 'admin-local',
      }),
    ).toThrow('local PostgreSQL target');
    expect(
      loadUatAuthorityConfig({
        APP_ENV: 'development',
        DATABASE_URL: 'postgresql://test:test@localhost/test',
        BOOTSTRAP_COMPANY_CODE: 'LOCAL',
        BOOTSTRAP_ADMIN_USERNAME: 'admin-local',
      }),
    ).toMatchObject({
      appEnv: 'development',
      companyCode: 'LOCAL',
      administratorUsername: 'admin-local',
    });
  });

  it.each(['missing', 'denied'])(
    'rejects %s company scope without creating a broad replacement scope',
    async (kind) => {
      const seeded = await tenant();
      if (kind === 'missing')
        await sql`DELETE FROM user_scopes WHERE company_id=${seeded.company_id}`.execute(db);
      else
        await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES (${seeded.company_id},${seeded.administrator_user_id},'COMPANY',${seeded.company_id},'DENY',${seeded.administrator_user_id})`.execute(
          db,
        );
      const before = await footprint(seeded.company_id);
      await expect(bootstrapUatAuthority(db, development, seeded.input)).rejects.toThrow(
        'existing COMPANY ALLOW without DENY',
      );
      expect(await footprint(seeded.company_id)).toEqual(before);
    },
  );

  it('revokes access and refresh lineage, erases retry recovery, and requires fresh login and CSRF', async () => {
    const seeded = await tenant();
    const { auth, access, iam } = services();
    const login = () =>
      auth.login(seeded.company_id, randomUUID(), 'uat-local-source', randomUUID(), {
        username: seeded.input.administratorUsername,
        password,
        client_type: 'OPERATIONS_WEB',
      });
    const old = await login();
    const oldActor = await auth.validateAccessToken(
      stringValue(old.data.access_token),
      randomUUID(),
    );
    const roleId = await emptyRole(seeded.company_id, seeded.administrator_user_id);
    const permission = await sql<{
      id: string;
    }>`SELECT id FROM permissions WHERE code='master.product.read'`.execute(db);
    await expect(
      iam.replaceRolePermissions(oldActor, roleId, randomUUID(), 1, [
        { permission_id: permission.rows[0]!.id, effect: 'ALLOW' },
      ]),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const rotationKey = randomUUID();
    const rotated = await auth.refresh(
      old.refreshToken!,
      old.csrfToken!,
      rotationKey,
      randomUUID(),
    );
    const result = await bootstrapUatAuthority(db, development, seeded.input);
    expect(result.revoked_session_ids).toContain(stringValue(old.data.session_id));
    for (const token of [
      stringValue(old.data.access_token),
      stringValue(rotated.data.access_token),
    ]) {
      await expect(auth.validateAccessToken(token, randomUUID())).rejects.toMatchObject({
        code: 'AUTH_SESSION_REVOKED',
      });
    }
    await expect(
      auth.refresh(rotated.refreshToken!, old.csrfToken!, randomUUID(), randomUUID()),
    ).rejects.toMatchObject({ code: 'AUTH_SESSION_REVOKED' });
    const lineage = await sql<{
      status: string;
      security_epoch: number;
      family_status: string;
      live_tokens: number;
      retry_secrets: number;
    }>`
      SELECT s.status,s.security_epoch,f.status AS family_status,
        (SELECT count(*)::int FROM refresh_tokens t WHERE t.refresh_token_family_id=f.id AND t.revoked_at IS NULL) AS live_tokens,
        (SELECT count(*)::int FROM refresh_tokens t WHERE t.refresh_token_family_id=f.id AND (t.retry_token_ciphertext IS NOT NULL OR t.retry_encryption_key_id IS NOT NULL OR t.retry_recoverable_until IS NOT NULL)) AS retry_secrets
      FROM user_sessions s JOIN refresh_token_families f ON f.user_session_id=s.id WHERE s.id=${old.data.session_id}
    `.execute(db);
    expect(lineage.rows[0]).toMatchObject({
      status: 'REVOKED',
      security_epoch: oldActor.securityEpoch + 1,
      family_status: 'REVOKED',
      live_tokens: 0,
      retry_secrets: 0,
    });
    // Recovery ciphertext was erased, so the consumed predecessor follows canonical reuse detection.
    await expect(
      auth.refresh(old.refreshToken!, old.csrfToken!, rotationKey, randomUUID()),
    ).rejects.toMatchObject({ code: 'AUTH_REFRESH_REUSED' });
    const fresh = await login();
    expect(fresh.data.session_id).not.toBe(old.data.session_id);
    expect(fresh.csrfToken).not.toBe(old.csrfToken);
    const freshActor = await auth.validateAccessToken(
      stringValue(fresh.data.access_token),
      randomUUID(),
    );
    expect(await access.permissions(freshActor)).toEqual(
      [...F0A_BOOTSTRAP_PERMISSIONS, ...F1A_UAT_PERMISSIONS].sort(),
    );
    await expect(
      auth.refresh(fresh.refreshToken!, old.csrfToken!, randomUUID(), randomUUID()),
    ).rejects.toMatchObject({ code: 'AUTH_CSRF_FAILED' });
    const beforeReplay = await footprint(seeded.company_id);
    await bootstrapUatAuthority(db, development, seeded.input);
    expect(await footprint(seeded.company_id)).toEqual(beforeReplay);
    await expect(
      auth.validateAccessToken(stringValue(fresh.data.access_token), randomUUID()),
    ).resolves.toMatchObject({ userId: seeded.administrator_user_id });
  }, 30_000);

  it('uses an existing effective role-derived company scope without creating another scope', async () => {
    const seeded = await tenant();
    await sql`UPDATE user_scopes SET user_id=NULL,role_id=(SELECT id FROM roles WHERE company_id=${seeded.company_id} AND code='SYSTEM_ADMIN') WHERE company_id=${seeded.company_id}`.execute(
      db,
    );
    const before = await systemAuthority(seeded.company_id);
    await bootstrapUatAuthority(db, development, seeded.input);
    expect(await systemAuthority(seeded.company_id)).toEqual(before);
  });

  it('rejects an unexpected role scope and effective business DENY instead of overriding either', async () => {
    const seeded = await tenant();
    const roleId = await emptyRole(seeded.company_id, seeded.administrator_user_id);
    await sql`INSERT INTO user_scopes(company_id,role_id,scope_type,scope_id,effect,created_by) VALUES (${seeded.company_id},${roleId},'COMPANY',${seeded.company_id},'ALLOW',${seeded.administrator_user_id})`.execute(
      db,
    );
    const beforeScope = await footprint(seeded.company_id);
    await expect(bootstrapUatAuthority(db, development, seeded.input)).rejects.toThrow(
      'rely on existing user scope',
    );
    expect(await footprint(seeded.company_id)).toEqual(beforeScope);
    await sql`DELETE FROM user_scopes WHERE company_id=${seeded.company_id} AND role_id=${roleId}`.execute(
      db,
    );
    const denyRole = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES (${denyRole},${seeded.company_id},'UAT_DENY','UAT Deny',${seeded.administrator_user_id})`.execute(
      db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,created_by) VALUES (${seeded.company_id},${seeded.administrator_user_id},${denyRole},${seeded.administrator_user_id})`.execute(
      db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${seeded.company_id},${denyRole},id,'DENY',${seeded.administrator_user_id} FROM permissions WHERE code='master.product.read'`.execute(
      db,
    );
    const beforeDeny = await footprint(seeded.company_id);
    await expect(bootstrapUatAuthority(db, development, seeded.input)).rejects.toThrow(
      'effective F1-A DENY',
    );
    expect(await footprint(seeded.company_id)).toEqual(beforeDeny);
  });

  it('revokes every current assignee affected when an existing role permission set changes', async () => {
    const seeded = await tenant();
    const roleId = await emptyRole(seeded.company_id, seeded.administrator_user_id);
    const secondUser = randomUUID();
    await sql`INSERT INTO users(id,company_id,username,password_hash,account_status,created_by) SELECT ${secondUser},company_id,'other-assignee',password_hash,'ACTIVE',${seeded.administrator_user_id} FROM users WHERE id=${seeded.administrator_user_id}`.execute(
      db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,created_by) VALUES (${seeded.company_id},${secondUser},${roleId},${seeded.administrator_user_id})`.execute(
      db,
    );
    const { auth } = services();
    const first = await auth.login(seeded.company_id, randomUUID(), 'uat-assignee', randomUUID(), {
      username: seeded.input.administratorUsername,
      password,
      client_type: 'OPERATIONS_WEB',
    });
    const second = await auth.login(seeded.company_id, randomUUID(), 'uat-assignee', randomUUID(), {
      username: 'other-assignee',
      password,
      client_type: 'OPERATIONS_WEB',
    });
    const result = await bootstrapUatAuthority(db, development, seeded.input);
    expect(result.revoked_session_ids).toEqual(
      [stringValue(first.data.session_id), stringValue(second.data.session_id)].sort(),
    );
    for (const issued of [first, second]) {
      await expect(
        auth.validateAccessToken(stringValue(issued.data.access_token), randomUUID()),
      ).rejects.toMatchObject({ code: 'AUTH_SESSION_REVOKED' });
      await expect(
        auth.refresh(issued.refreshToken!, issued.csrfToken!, randomUUID(), randomUUID()),
      ).rejects.toMatchObject({ code: 'AUTH_SESSION_REVOKED' });
    }
  }, 30_000);

  it('rolls authority, session revocation, audit, and idempotency back if outbox evidence fails', async () => {
    const seeded = await tenant();
    const { auth } = services();
    const issued = await auth.login(seeded.company_id, randomUUID(), 'uat-rollback', randomUUID(), {
      username: seeded.input.administratorUsername,
      password,
      client_type: 'OPERATIONS_WEB',
    });
    const before = await footprint(seeded.company_id);
    await sql`CREATE FUNCTION reject_uat_evidence() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected UAT outbox failure'; END $$`.execute(
      db,
    );
    await sql`CREATE TRIGGER reject_uat_evidence BEFORE INSERT ON outbox_events FOR EACH ROW WHEN (NEW.event_type='bootstrap.uat_authority.reconciled') EXECUTE FUNCTION reject_uat_evidence()`.execute(
      db,
    );
    try {
      await expect(bootstrapUatAuthority(db, development, seeded.input)).rejects.toThrow(
        'injected UAT outbox failure',
      );
      expect(await footprint(seeded.company_id)).toEqual(before);
      await expect(
        auth.validateAccessToken(stringValue(issued.data.access_token), randomUUID()),
      ).resolves.toMatchObject({ userId: seeded.administrator_user_id });
      await expect(
        auth.refresh(issued.refreshToken!, issued.csrfToken!, randomUUID(), randomUUID()),
      ).resolves.toHaveProperty('refreshToken');
    } finally {
      await sql`DROP TRIGGER reject_uat_evidence ON outbox_events`.execute(db);
      await sql`DROP FUNCTION reject_uat_evidence()`.execute(db);
    }
  }, 30_000);

  it('fails replay closed after permission drift, with no silent regrant', async () => {
    const seeded = await tenant();
    const result = await bootstrapUatAuthority(db, development, seeded.input);
    await sql`DELETE FROM role_permissions WHERE company_id=${seeded.company_id} AND role_id=${result.role_id}`.execute(
      db,
    );
    const before = await footprint(seeded.company_id);
    await expect(bootstrapUatAuthority(db, development, seeded.input)).rejects.toThrow(
      'replay conflicts',
    );
    expect(await footprint(seeded.company_id)).toEqual(before);
  });
});
