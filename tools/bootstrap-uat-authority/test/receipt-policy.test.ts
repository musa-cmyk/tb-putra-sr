import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import type { Database } from '@tbpsr/database';
import { sql, type KyselyPlugin } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  checkerTestDatabase,
  config,
  password,
  uatFixture,
} from '../../bootstrap-uat-checker/test/fixtures.js';
import { bootstrapUatAuthority, F4_RECEIPT_POLICY_UAT_PERMISSIONS } from '../src/bootstrap.js';

const profile = 'F4_RECEIPT_POLICY' as const;
const roleCode = 'LOCAL_UAT_F4_RECEIPT_POLICY';
const roleName = 'Local UAT F4 receipt policy configuration';
describe('owner-approved explicit local receipt-policy authority', () => {
  let db: Database;
  let close: () => Promise<void>;
  beforeAll(async () => {
    ({ database: db, close } = await checkerTestDatabase());
  }, 60_000);
  afterAll(async () => close?.());
  async function footprint(company: string) {
    return (
      await sql`SELECT
        (SELECT json_agg(to_jsonb(r) ORDER BY id) FROM roles r WHERE company_id=${company}) AS roles,
        (SELECT json_agg(to_jsonb(rp) ORDER BY role_id,permission_id) FROM role_permissions rp WHERE company_id=${company}) AS permissions,
        (SELECT json_agg(to_jsonb(ur) ORDER BY user_id,role_id,effective_from) FROM user_roles ur WHERE company_id=${company}) AS assignments,
        (SELECT json_agg(to_jsonb(s) ORDER BY id) FROM user_sessions s WHERE company_id=${company}) AS sessions,
        (SELECT count(*) FROM audit_logs WHERE company_id=${company}) AS audits,
        (SELECT count(*) FROM outbox_events WHERE company_id=${company}) AS events,
        (SELECT count(*) FROM idempotency_keys WHERE company_id=${company}) AS commands,
        (SELECT count(*) FROM sku_receipt_policies WHERE company_id=${company}) AS policies
      `.execute(db)
    ).rows;
  }
  async function emptyRole(f: Awaited<ReturnType<typeof uatFixture>>) {
    const id = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,created_by)
      VALUES(${id},${f.actor.companyId},${roleCode},${roleName},${f.actor.userId})`.execute(db);
    return id;
  }
  it.each([
    { ...config, appEnv: 'production' },
    { ...config, nodeEnv: 'production' },
    { ...config, databaseUrl: 'postgresql://fixture@remote.invalid/test' },
    { ...config, databaseUrl: 'https://localhost/test' },
  ])('fails before DB access outside explicit local PostgreSQL development', async (runtime) => {
    await expect(
      bootstrapUatAuthority(
        db,
        runtime,
        { companyCode: 'unused', administratorUsername: 'unused' },
        profile,
      ),
    ).rejects.toThrow();
  });
  it('creates exactly two permissions, preserves all existing roles/checker, revokes maker and replays without new side effects', async () => {
    const f = await uatFixture(db);
    const checkerLogin = await f.auth.login(
      f.actor.companyId,
      randomUUID(),
      'independent-receipt-checker',
      randomUUID(),
      {
        username: f.input.checkerUsername,
        password,
        client_type: 'OPERATIONS_WEB',
      },
    );
    if ('error' in checkerLogin || typeof checkerLogin.data.access_token !== 'string')
      throw new Error('Independent fixture login failed');
    const before = await footprint(f.actor.companyId);
    const first = await bootstrapUatAuthority(db, config, f.input, profile);
    expect(first.replayed).toBe(false);
    expect(first.revoked_session_ids).toContain(f.actor.sessionId);
    const permissions = await sql<{ code: string; effect: string }>`
      SELECT p.code,rp.effect FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id
      WHERE rp.company_id=${f.actor.companyId} AND rp.role_id=${first.role_id}`.execute(db);
    expect(permissions.rows.map((p) => p.code).sort()).toEqual(
      [...F4_RECEIPT_POLICY_UAT_PERMISSIONS].sort(),
    );
    expect(permissions.rows.every((p) => p.effect === 'ALLOW')).toBe(true);
    expect(
      (await sql`SELECT code,name,system_role FROM roles WHERE id=${first.role_id}`.execute(db))
        .rows[0],
    ).toEqual({ code: roleCode, name: roleName, system_role: false });
    const after = await footprint(f.actor.companyId);
    for (const field of ['roles', 'permissions', 'assignments'] as const) {
      const original = before[0]![field] as Array<Record<string, unknown>>;
      const preserved = (after[0]![field] as Array<Record<string, unknown>>).filter(
        (r) => r.id !== first.role_id && r.role_id !== first.role_id,
      );
      expect(preserved).toEqual(original);
    }
    expect(after[0]!.policies).toBe(before[0]!.policies);
    await expect(
      f.auth.validateAccessToken(checkerLogin.data.access_token, randomUUID()),
    ).resolves.toMatchObject({ userId: f.checker!.checker_user_id });
    await expect(f.auth.validateAccessToken(f.token, randomUUID())).rejects.toMatchObject({
      code: 'AUTH_SESSION_REVOKED',
    });
    const login = await f.auth.login(
      f.actor.companyId,
      randomUUID(),
      'receipt-replay',
      randomUUID(),
      {
        username: f.input.administratorUsername,
        password,
        client_type: 'OPERATIONS_WEB',
      },
    );
    if ('error' in login || typeof login.data.access_token !== 'string')
      throw new Error('Fixture login failed');
    const replayBefore = await footprint(f.actor.companyId);
    expect(await bootstrapUatAuthority(db, config, f.input, profile)).toEqual({
      ...first,
      replayed: true,
    });
    expect(await footprint(f.actor.companyId)).toEqual(replayBefore);
    await expect(
      f.auth.validateAccessToken(login.data.access_token, randomUUID()),
    ).resolves.toMatchObject({ userId: f.actor.userId });
    const evidence = await sql`SELECT
      (SELECT count(*)::int FROM audit_logs WHERE company_id=${f.actor.companyId} AND action='bootstrap.uat_receipt_policy_authority.reconciled') AS audits,
      (SELECT count(*)::int FROM outbox_events WHERE company_id=${f.actor.companyId} AND event_type='bootstrap.uat_receipt_policy_authority.reconciled') AS events,
      (SELECT count(*)::int FROM user_scopes WHERE company_id=${f.actor.companyId} AND role_id=${first.role_id}) AS scopes`.execute(
      db,
    );
    expect(evidence.rows[0]).toEqual({ audits: 1, events: 1, scopes: 0 });
  });
  it('adopts a canonical empty role without duplication', async () => {
    const f = await uatFixture(db),
      id = await emptyRole(f);
    const result = await bootstrapUatAuthority(db, config, f.input, profile);
    expect(result.role_id).toBe(id);
    expect(
      (
        await sql`SELECT count(*)::int AS count FROM roles WHERE company_id=${f.actor.companyId} AND code=${roleCode}`.execute(
          db,
        )
      ).rows[0]!.count,
    ).toBe(1);
  });
  it.each(['system', 'inactive', 'name'] as const)(
    'rejects conflicting %s role state atomically',
    async (state) => {
      const f = await uatFixture(db),
        id = await emptyRole(f);
      if (state === 'system')
        await sql`UPDATE roles SET system_role=true,version_no=version_no+1 WHERE id=${id}`.execute(
          db,
        );
      if (state === 'inactive')
        await sql`UPDATE roles SET active=false,version_no=version_no+1 WHERE id=${id}`.execute(db);
      if (state === 'name')
        await sql`UPDATE roles SET name='Different authority',version_no=version_no+1 WHERE id=${id}`.execute(
          db,
        );
      const before = await footprint(f.actor.companyId);
      await expect(bootstrapUatAuthority(db, config, f.input, profile)).rejects.toThrow(
        'Conflicting',
      );
      expect(await footprint(f.actor.companyId)).toEqual(before);
    },
  );
  it.each(['extra', 'deny'] as const)(
    'rejects %s role permissions without removing history',
    async (kind) => {
      const f = await uatFixture(db),
        id = await emptyRole(f);
      const code = kind === 'extra' ? 'approval.action.create' : 'master.sku_receipt_policy.create';
      const effect = kind === 'extra' ? 'ALLOW' : 'DENY';
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.actor.companyId},${id},id,${effect},${f.actor.userId} FROM permissions WHERE code=${code}`.execute(
        db,
      );
      const before = await footprint(f.actor.companyId);
      await expect(bootstrapUatAuthority(db, config, f.input, profile)).rejects.toThrow(
        'Conflicting',
      );
      expect(await footprint(f.actor.companyId)).toEqual(before);
    },
  );
  it('rejects a role assigned to another identity', async () => {
    const f = await uatFixture(db),
      id = await emptyRole(f);
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES(${f.actor.companyId},${f.checker!.checker_user_id},${id},now(),${f.actor.userId})`.execute(
      db,
    );
    const before = await footprint(f.actor.companyId);
    await expect(bootstrapUatAuthority(db, config, f.input, profile)).rejects.toThrow(
      'another identity',
    );
    expect(await footprint(f.actor.companyId)).toEqual(before);
  });
  it.each(['company', 'permission', 'role_scope'] as const)(
    'preserves %s DENY/scope and writes no partial authority',
    async (kind) => {
      const f = await uatFixture(db),
        id = await emptyRole(f);
      if (kind === 'company')
        await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.actor.companyId},${f.actor.userId},'COMPANY',${f.actor.companyId},'DENY',${f.actor.userId})`.execute(
          db,
        );
      if (kind === 'role_scope')
        await sql`INSERT INTO user_scopes(company_id,role_id,scope_type,scope_id,effect,created_by) VALUES(${f.actor.companyId},${id},'COMPANY',${f.actor.companyId},'ALLOW',${f.actor.userId})`.execute(
          db,
        );
      if (kind === 'permission')
        await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.actor.companyId},r.id,p.id,'DENY',${f.actor.userId} FROM roles r CROSS JOIN permissions p WHERE r.company_id=${f.actor.companyId} AND r.code='MASTER_DATA_ADMIN' AND p.code='master.sku_receipt_policy.create'`.execute(
          db,
        );
      const before = await footprint(f.actor.companyId);
      await expect(bootstrapUatAuthority(db, config, f.input, profile)).rejects.toThrow();
      expect(await footprint(f.actor.companyId)).toEqual(before);
    },
  );
  it('cannot adopt another tenant identity', async () => {
    const f = await uatFixture(db),
      other = await uatFixture(db);
    const before = await footprint(f.actor.companyId);
    await expect(
      bootstrapUatAuthority(
        db,
        config,
        { ...f.input, administratorUsername: other.input.administratorUsername },
        profile,
      ),
    ).rejects.toThrow('administrator');
    expect(await footprint(f.actor.companyId)).toEqual(before);
  });
  it('outbox failure rolls back authority, sessions, audit and idempotency atomically', async () => {
    const f = await uatFixture(db),
      before = await footprint(f.actor.companyId);
    const fail: KyselyPlugin = {
      transformQuery({ node }) {
        if (
          node.kind === 'RawNode' &&
          node.sqlFragments.join('').includes('INSERT INTO outbox_events')
        )
          throw Error('Injected receipt authority outbox failure');
        return node;
      },
      transformResult({ result }) {
        return Promise.resolve(result);
      },
    };
    await expect(
      bootstrapUatAuthority(db.withPlugin(fail), config, f.input, profile),
    ).rejects.toThrow('Injected');
    expect(await footprint(f.actor.companyId)).toEqual(before);
    await expect(f.auth.validateAccessToken(f.token, randomUUID())).resolves.toMatchObject({
      userId: f.actor.userId,
    });
  });
  it('CLI rejects implicit development and production without connecting or leaking configuration', () => {
    for (const appEnv of ['', 'production']) {
      const result = spawnSync(
        process.execPath,
        ['node_modules/tsx/dist/cli.mjs', 'tools/bootstrap-uat-authority/src/receipt-policy.ts'],
        {
          encoding: 'utf8',
          timeout: 15_000,
          env: { ...process.env, APP_ENV: appEnv, DATABASE_URL: config.databaseUrl },
        },
      );
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(
        'Local receipt-policy authority ceremony failed; inspect local identity, scope and catalog.\n',
      );
    }
  }, 40_000);
  (process.env.RUN_UAT_CLI === 'true' && process.env.UAT_POSTGRES_URL ? it : it.skip)(
    'supported receipt-policy CLI adopts then replays on disposable native PostgreSQL',
    async () => {
      const f = await uatFixture(db),
        id = await emptyRole(f);
      const invoke = () =>
        spawnSync(
          process.execPath,
          ['node_modules/tsx/dist/cli.mjs', 'tools/bootstrap-uat-authority/src/receipt-policy.ts'],
          {
            encoding: 'utf8',
            timeout: 30_000,
            env: {
              ...process.env,
              APP_ENV: 'development',
              NODE_ENV: 'test',
              DATABASE_URL: process.env.UAT_POSTGRES_URL,
              BOOTSTRAP_COMPANY_CODE: f.input.companyCode,
              BOOTSTRAP_ADMIN_USERNAME: f.input.administratorUsername,
            },
          },
        );
      const first = invoke();
      expect(first.status).toBe(0);
      expect(first.stderr).toBe('');
      const result = JSON.parse(first.stdout) as { role_id: string; replayed: boolean };
      expect(result).toMatchObject({ role_id: id, replayed: false });
      const before = await footprint(f.actor.companyId),
        replay = invoke();
      expect(replay.status).toBe(0);
      expect(replay.stderr).toBe('');
      expect(JSON.parse(replay.stdout)).toEqual({ ...result, replayed: true });
      expect(await footprint(f.actor.companyId)).toEqual(before);
    },
    60_000,
  );
  (process.env.UAT_POSTGRES_URL ? it : it.skip)(
    'native concurrent ceremonies serialize to one authority change and one replay',
    async () => {
      const f = await uatFixture(db);
      const results = await Promise.all([
        bootstrapUatAuthority(db, config, f.input, profile),
        bootstrapUatAuthority(db, config, f.input, profile),
      ]);
      expect(results.map((r) => r.replayed).sort()).toEqual([false, true]);
      expect(new Set(results.map((r) => r.role_id)).size).toBe(1);
      expect(
        (
          await sql`SELECT count(*)::int AS count FROM outbox_events WHERE company_id=${f.actor.companyId} AND event_type='bootstrap.uat_receipt_policy_authority.reconciled'`.execute(
            db,
          )
        ).rows[0]!.count,
      ).toBe(1);
    },
    30_000,
  );
});
