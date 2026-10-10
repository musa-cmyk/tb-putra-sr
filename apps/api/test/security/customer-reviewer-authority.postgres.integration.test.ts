import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { Global, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { createDatabase, createPool, type Database } from '@tbpsr/database';
import { sql, type KyselyPlugin } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  bootstrapUatAuthority,
  CUSTOMER_REVIEWER_UAT_PERMISSIONS,
} from '../../../../tools/bootstrap-uat-authority/src/bootstrap.js';
import {
  config,
  password,
  uatFixture,
} from '../../../../tools/bootstrap-uat-checker/test/fixtures.js';
import { HttpExceptionFilter } from '../../src/common/http-exception.filter.js';
import { DATABASE, SERVER_CONFIG } from '../../src/infrastructure/tokens.js';
import { CustomerMasterModule } from '../../src/modules/customer-master/customer.module.js';
import {
  AuthenticationGuard,
  AuthorizationGuard,
} from '../../src/modules/identity-access/auth.guard.js';
import { IdentityAccessModule } from '../../src/modules/identity-access/identity-access.module.js';

const profile = 'CUSTOMER_REVIEWER' as const;
const roleCode = 'LOCAL_UAT_CUSTOMER_REVIEWER';
const roleName = 'Local UAT Customer Reviewer';
const runtime = { ...config, databaseUrl: 'postgresql://fixture@localhost/tbpsr' };

describe('Customer reviewer local-only target guard', () => {
  it.each([
    { ...runtime, appEnv: '' },
    { ...runtime, appEnv: 'test' },
    { ...runtime, appEnv: 'staging' },
    { ...runtime, appEnv: 'production' },
    { ...runtime, nodeEnv: 'production' },
    { ...runtime, databaseUrl: 'postgresql://fixture@remote.invalid/tbpsr' },
    { ...runtime, databaseUrl: 'https://localhost/tbpsr' },
    { ...runtime, databaseUrl: 'postgresql://fixture@localhost/other' },
  ])('rejects unauthorized runtime before database access', async (input) => {
    const db = {
      transaction: () => {
        throw Error('Unexpected database access');
      },
    } as unknown as Database;
    await expect(
      bootstrapUatAuthority(
        db,
        input,
        { companyCode: 'unused', administratorUsername: 'unused' },
        profile,
      ),
    ).rejects.toThrow(/local|development|tbpsr/i);
  });
  it('CLI reports a redacted failure for a wrong database', () => {
    const result = spawnSync(
      process.execPath,
      ['node_modules/tsx/dist/cli.mjs', 'tools/bootstrap-uat-authority/src/customer-reviewer.ts'],
      {
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          ...process.env,
          APP_ENV: 'development',
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://fixture@localhost/other',
        },
      },
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(
      'Local customer-reviewer authority ceremony failed; inspect local identity, scope and catalog.\n',
    );
  });
});

// This DB name is mandated by the ceremony. The opt-in URL must identify an
// independently created disposable server, never the active Docker UAT server.
describe.runIf(
  process.env.CUSTOMER_REVIEWER_TEST_DISPOSABLE === 'true' && Boolean(process.env.UAT_POSTGRES_URL),
)('Customer reviewer / AC-ADM-01 / AC-MST-02 / DEC-F0A-OWNER-02 native PostgreSQL', () => {
  let db: Database;
  beforeAll(async () => {
    const address = new URL(process.env.UAT_POSTGRES_URL!);
    if (
      address.pathname !== '/tbpsr' ||
      !['127.0.0.1', 'localhost'].includes(address.hostname) ||
      !address.port
    )
      throw Error('An explicit disposable localhost PostgreSQL server is required');
    db = createDatabase(createPool(address.toString()));
    const actual = await sql<{
      name: string;
      version: string;
    }>`SELECT current_database() AS name,current_setting('server_version') AS version`.execute(db);
    expect(actual.rows[0]).toMatchObject({ name: 'tbpsr' });
    expect(actual.rows[0]!.version).toMatch(/^17\./);
  });
  afterAll(async () => db?.destroy());
  async function footprint(company: string) {
    return (
      await sql`SELECT
      (SELECT json_agg(to_jsonb(r) ORDER BY id) FROM roles r WHERE company_id=${company}) AS roles,
      (SELECT json_agg(to_jsonb(rp) ORDER BY role_id,permission_id) FROM role_permissions rp WHERE company_id=${company}) AS permissions,
      (SELECT json_agg(to_jsonb(ur) ORDER BY user_id,role_id,effective_from) FROM user_roles ur WHERE company_id=${company}) AS assignments,
      (SELECT json_agg(to_jsonb(s) ORDER BY scope_type,scope_id,user_id,role_id) FROM user_scopes s WHERE company_id=${company}) AS scopes,
      (SELECT json_agg(json_build_object('id',id,'status',status,'version_no',version_no,'security_epoch',security_epoch) ORDER BY id) FROM user_sessions WHERE company_id=${company}) AS sessions,
      (SELECT json_agg(json_build_object('id',id,'status',status,'version_no',version_no) ORDER BY id) FROM refresh_token_families WHERE company_id=${company}) AS families,
      (SELECT count(*) FROM audit_logs WHERE company_id=${company}) AS audits,
      (SELECT count(*) FROM outbox_events WHERE company_id=${company}) AS events,
      (SELECT count(*) FROM idempotency_keys WHERE company_id=${company}) AS commands,
      (SELECT count(*) FROM customers WHERE company_id=${company}) AS customers,
      (SELECT count(*) FROM customer_types WHERE company_id=${company}) AS types
    `.execute(db)
    ).rows[0]!;
  }
  async function emptyRole(f: Awaited<ReturnType<typeof uatFixture>>) {
    const id = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES(${id},${f.actor.companyId},${roleCode},${roleName},${f.actor.userId})`.execute(
      db,
    );
    return id;
  }
  async function login(
    f: Awaited<ReturnType<typeof uatFixture>>,
    username = f.input.administratorUsername,
  ) {
    const result = await f.auth.login(
      f.actor.companyId,
      randomUUID(),
      'isolated-reviewer-verification',
      randomUUID(),
      { username, password, client_type: 'OPERATIONS_WEB' },
    );
    if ('error' in result || typeof result.data.access_token !== 'string')
      throw Error('Fixture login failed');
    return result.data.access_token;
  }
  it('creates only two read grants; keeps existing roles/scopes/data; revokes only the administrator and replay preserves fresh sessions/evidence', async () => {
    const f = await uatFixture(db);
    const checkerToken = await login(f, f.input.checkerUsername);
    const before = await footprint(f.actor.companyId);
    const first = await bootstrapUatAuthority(db, runtime, f.input, profile);
    expect(first.replayed).toBe(false);
    expect(first.revoked_session_ids).toEqual([f.actor.sessionId]);
    expect(first.reauthentication_required).toBe(true);
    const after = await footprint(f.actor.companyId);
    for (const field of ['roles', 'permissions', 'assignments'] as const) {
      expect(
        (after[field] as Array<Record<string, unknown>>).filter(
          (r) => r.id !== first.role_id && r.role_id !== first.role_id,
        ),
      ).toEqual(before[field]);
    }
    for (const field of ['scopes', 'customers', 'types'] as const)
      expect(after[field]).toEqual(before[field]);
    expect(
      (await sql`SELECT code,name,system_role FROM roles WHERE id=${first.role_id}`.execute(db))
        .rows[0],
    ).toEqual({ code: roleCode, name: roleName, system_role: false });
    const permissions = await sql<{
      code: string;
      effect: string;
    }>`SELECT p.code,rp.effect FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE rp.role_id=${first.role_id} ORDER BY p.code`.execute(
      db,
    );
    expect(permissions.rows).toEqual(
      CUSTOMER_REVIEWER_UAT_PERMISSIONS.map((code) => ({ code, effect: 'ALLOW' })),
    );
    await expect(f.auth.validateAccessToken(f.token, randomUUID())).rejects.toMatchObject({
      code: 'AUTH_SESSION_REVOKED',
    });
    await expect(f.auth.validateAccessToken(checkerToken, randomUUID())).resolves.toMatchObject({
      userId: f.checker!.checker_user_id,
    });
    const lineage =
      await sql`SELECT s.status,s.security_epoch,s.version_no,f.status AS family_status,
      bool_and(t.revoked_at IS NOT NULL AND t.retry_token_ciphertext IS NULL AND t.retry_encryption_key_id IS NULL AND t.retry_recoverable_until IS NULL) AS tokens_revoked
      FROM user_sessions s JOIN refresh_token_families f ON f.user_session_id=s.id JOIN refresh_tokens t ON t.refresh_token_family_id=f.id
      WHERE s.id=${f.actor.sessionId} GROUP BY s.id,f.status`.execute(db);
    expect(lineage.rows[0]).toMatchObject({
      status: 'REVOKED',
      security_epoch: 2,
      version_no: 2,
      family_status: 'REVOKED',
      tokens_revoked: true,
    });
    const fresh = await login(f);
    const replayBefore = await footprint(f.actor.companyId);
    expect(await bootstrapUatAuthority(db, runtime, f.input, profile)).toEqual({
      ...first,
      replayed: true,
    });
    expect(await footprint(f.actor.companyId)).toEqual(replayBefore);
    await expect(f.auth.validateAccessToken(fresh, randomUUID())).resolves.toMatchObject({
      userId: f.actor.userId,
    });
    const evidence = await sql`SELECT
      (SELECT count(*)::int FROM audit_logs WHERE company_id=${f.actor.companyId} AND action='bootstrap.uat_customer_reviewer.reconciled') AS audits,
      (SELECT count(*)::int FROM outbox_events WHERE company_id=${f.actor.companyId} AND event_type='bootstrap.uat_customer_reviewer.reconciled') AS events,
      (SELECT count(*)::int FROM audit_logs WHERE company_id=${f.actor.companyId} AND action='auth.session.revoked' AND request_id=${`bootstrap:uat-customer-reviewer:${f.actor.companyId}`}) AS revocations
      `.execute(db);
    expect(evidence.rows[0]).toEqual({ audits: 1, events: 1, revocations: 1 });
  }, 30_000);
  it('adopts a canonical role instead of duplicating it', async () => {
    const f = await uatFixture(db),
      id = await emptyRole(f);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.actor.companyId},${id},p.id,'ALLOW',${f.actor.userId} FROM permissions p
      WHERE code=ANY(${[...CUSTOMER_REVIEWER_UAT_PERMISSIONS]}::text[])`.execute(db);
    expect((await bootstrapUatAuthority(db, runtime, f.input, profile)).role_id).toBe(id);
  });
  it('adopts an identical existing assignment without unnecessary session revocation', async () => {
    const f = await uatFixture(db),
      id = await emptyRole(f);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.actor.companyId},${id},p.id,'ALLOW',${f.actor.userId} FROM permissions p
      WHERE code=ANY(${[...CUSTOMER_REVIEWER_UAT_PERMISSIONS]}::text[])`.execute(db);
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES(${f.actor.companyId},${f.actor.userId},${id},now(),${f.actor.userId})`.execute(db);
    const result = await bootstrapUatAuthority(db, runtime, f.input, profile);
    expect(result).toMatchObject({
      role_id: id,
      reauthentication_required: false,
      revoked_session_ids: [],
    });
    await expect(f.auth.validateAccessToken(f.token, randomUUID())).resolves.toMatchObject({
      userId: f.actor.userId,
    });
    const before = await footprint(f.actor.companyId);
    expect(await bootstrapUatAuthority(db, runtime, f.input, profile)).toEqual({
      ...result,
      replayed: true,
    });
    expect(await footprint(f.actor.companyId)).toEqual(before);
  });
  it.each(['empty', 'partial'] as const)(
    'rejects existing %s permission drift without silent reconciliation',
    async (kind) => {
      const f = await uatFixture(db),
        id = await emptyRole(f);
      if (kind === 'partial')
        await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.actor.companyId},${id},p.id,'ALLOW',${f.actor.userId} FROM permissions p WHERE code='master.customer.read'`.execute(
          db,
        );
      const before = await footprint(f.actor.companyId);
      await expect(bootstrapUatAuthority(db, runtime, f.input, profile)).rejects.toThrow(
        'permission drift',
      );
      expect(await footprint(f.actor.companyId)).toEqual(before);
    },
  );
  it.each(
    ['read', 'create', 'update'].flatMap((action) =>
      ['master.customer', 'master.customer_type'].map((resource) => `${resource}.${action}`),
    ),
  )('requires the complete six-permission catalog, including %s', async (code) => {
    const f = await uatFixture(db),
      before = await footprint(f.actor.companyId),
      renamed = `fixture.missing.${randomUUID()}`;
    // Synthetic catalog fault on this disposable server only; preserve FK IDs.
    try {
      await sql`UPDATE permissions SET code=${renamed} WHERE code=${code}`.execute(db);
      await expect(bootstrapUatAuthority(db, runtime, f.input, profile)).rejects.toThrow(
        'six canonical Customer permissions',
      );
      expect(await footprint(f.actor.companyId)).toEqual(before);
    } finally {
      await sql`UPDATE permissions SET code=${code} WHERE code=${renamed}`.execute(db);
    }
  });
  it.each(['missing', 'checksum'] as const)(
    'requires verified migration 000024 when metadata is %s',
    async (kind) => {
      const f = await uatFixture(db),
        before = await footprint(f.actor.companyId);
      const original = (
        await sql<{
          version: string;
          name: string;
          checksum: string;
          applied_at: Date;
        }>`SELECT * FROM schema_migrations WHERE version='000024'`.execute(db)
      ).rows[0]!;
      try {
        if (kind === 'missing')
          await sql`DELETE FROM schema_migrations WHERE version='000024'`.execute(db);
        else
          await sql`UPDATE schema_migrations SET checksum=${'0'.repeat(64)} WHERE version='000024'`.execute(
            db,
          );
        await expect(bootstrapUatAuthority(db, runtime, f.input, profile)).rejects.toThrow(
          'migration verification failed',
        );
        expect(await footprint(f.actor.companyId)).toEqual(before);
      } finally {
        if (kind === 'missing')
          await sql`INSERT INTO schema_migrations(version,name,checksum,applied_at) VALUES(${original.version},${original.name},${original.checksum},${original.applied_at})`.execute(
            db,
          );
        else
          await sql`UPDATE schema_migrations SET checksum=${original.checksum} WHERE version='000024'`.execute(
            db,
          );
      }
    },
  );
  it('checks the actual database identity in addition to the configured URL', async () => {
    const address = new URL(process.env.UAT_POSTGRES_URL!);
    address.pathname = '/postgres';
    const other = createDatabase(createPool(address.toString()));
    try {
      await expect(
        bootstrapUatAuthority(
          other,
          runtime,
          { companyCode: 'unused', administratorUsername: 'unused' },
          profile,
        ),
      ).rejects.toThrow('local tbpsr database');
    } finally {
      await other.destroy();
    }
  });
  it('supported CLI creates authority and replays on the disposable server without revoking a fresh login', async () => {
    const f = await uatFixture(db);
    const invoke = () =>
      spawnSync(
        process.execPath,
        ['node_modules/tsx/dist/cli.mjs', 'tools/bootstrap-uat-authority/src/customer-reviewer.ts'],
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
    expect(result.replayed).toBe(false);
    const fresh = await login(f),
      before = await footprint(f.actor.companyId);
    const replay = invoke();
    expect(replay.status).toBe(0);
    expect(replay.stderr).toBe('');
    expect(JSON.parse(replay.stdout)).toEqual({ ...result, replayed: true });
    expect(await footprint(f.actor.companyId)).toEqual(before);
    await expect(f.auth.validateAccessToken(fresh, randomUUID())).resolves.toMatchObject({
      userId: f.actor.userId,
    });
  }, 60_000);
  it.each([
    'system',
    'inactive',
    'name',
    'extra',
    'deny',
    'other_identity',
    'role_scope',
    'future',
    'ending',
  ] as const)('rejects conflicting %s authority atomically', async (kind) => {
    const f = await uatFixture(db),
      id = await emptyRole(f);
    if (kind === 'system')
      await sql`UPDATE roles SET system_role=true,version_no=version_no+1 WHERE id=${id}`.execute(
        db,
      );
    if (kind === 'inactive')
      await sql`UPDATE roles SET active=false,version_no=version_no+1 WHERE id=${id}`.execute(db);
    if (kind === 'name')
      await sql`UPDATE roles SET name='Conflicting reviewer',version_no=version_no+1 WHERE id=${id}`.execute(
        db,
      );
    if (kind === 'extra' || kind === 'deny')
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.actor.companyId},${id},p.id,${kind === 'extra' ? 'ALLOW' : 'DENY'},${f.actor.userId} FROM permissions p WHERE code=${kind === 'extra' ? 'master.customer.create' : 'master.customer.read'}`.execute(
        db,
      );
    if (kind === 'other_identity')
      await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${f.actor.companyId},${f.checker!.checker_user_id},${id},now(),${f.actor.userId})`.execute(
        db,
      );
    if (kind === 'role_scope')
      await sql`INSERT INTO user_scopes(company_id,role_id,scope_type,scope_id,effect,created_by) VALUES(${f.actor.companyId},${id},'COMPANY',${f.actor.companyId},'ALLOW',${f.actor.userId})`.execute(
        db,
      );
    if (kind === 'future' || kind === 'ending')
      await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,effective_to,created_by) VALUES(${f.actor.companyId},${f.actor.userId},${id},now()+${kind === 'future' ? '1 day' : '-1 day'}::interval,now()+interval '2 days',${f.actor.userId})`.execute(
        db,
      );
    const before = await footprint(f.actor.companyId);
    await expect(bootstrapUatAuthority(db, runtime, f.input, profile)).rejects.toThrow();
    expect(await footprint(f.actor.companyId)).toEqual(before);
  });
  it.each([
    'company_deny',
    'permission_deny',
    'missing_allow',
    'non_admin',
    'inactive_admin',
    'wrong_tenant',
  ] as const)('rejects %s without granting authority', async (kind) => {
    const f = await uatFixture(db);
    if (kind === 'company_deny')
      await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.actor.companyId},${f.actor.userId},'COMPANY',${f.actor.companyId},'DENY',${f.actor.userId})`.execute(
        db,
      );
    if (kind === 'permission_deny')
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.actor.companyId},r.id,p.id,'DENY',${f.actor.userId} FROM roles r CROSS JOIN permissions p WHERE r.company_id=${f.actor.companyId} AND r.code='MASTER_DATA_ADMIN' AND p.code='master.customer.read'`.execute(
        db,
      );
    if (kind === 'missing_allow')
      await sql`DELETE FROM user_scopes WHERE company_id=${f.actor.companyId} AND user_id=${f.actor.userId}`.execute(
        db,
      );
    if (kind === 'non_admin')
      await sql`UPDATE user_roles SET effective_to=now() WHERE company_id=${f.actor.companyId} AND user_id=${f.actor.userId} AND role_id IN(SELECT id FROM roles WHERE company_id=${f.actor.companyId} AND code='SYSTEM_ADMIN')`.execute(
        db,
      );
    if (kind === 'inactive_admin')
      await sql`UPDATE users SET active=false,version_no=version_no+1 WHERE id=${f.actor.userId}`.execute(
        db,
      );
    const input =
      kind === 'wrong_tenant'
        ? { ...f.input, administratorUsername: (await uatFixture(db)).input.administratorUsername }
        : f.input;
    const before = await footprint(f.actor.companyId);
    await expect(bootstrapUatAuthority(db, runtime, input, profile)).rejects.toThrow();
    expect(await footprint(f.actor.companyId)).toEqual(before);
  });
  it.each(['audit_logs', 'outbox_events'] as const)(
    '%s failure rolls back authority, audit, idempotency and session lineage',
    async (table) => {
      const f = await uatFixture(db),
        before = await footprint(f.actor.companyId);
      const fail: KyselyPlugin = {
        transformQuery({ node }) {
          if (
            node.kind === 'RawNode' &&
            node.sqlFragments.join('').includes(`INSERT INTO ${table}`)
          )
            throw Error('Injected reviewer evidence failure');
          return node;
        },
        transformResult: ({ result }) => Promise.resolve(result),
      };
      await expect(
        bootstrapUatAuthority(db.withPlugin(fail), runtime, f.input, profile),
      ).rejects.toThrow('Injected');
      expect(await footprint(f.actor.companyId)).toEqual(before);
      await expect(f.auth.validateAccessToken(f.token, randomUUID())).resolves.toMatchObject({
        userId: f.actor.userId,
      });
    },
  );
  it('concurrent ceremonies produce one role, one change and one replay', async () => {
    const f = await uatFixture(db);
    const results = await Promise.all([
      bootstrapUatAuthority(db, runtime, f.input, profile),
      bootstrapUatAuthority(db, runtime, f.input, profile),
    ]);
    expect(results.map((r) => r.replayed).sort()).toEqual([false, true]);
    expect(new Set(results.map((r) => r.role_id)).size).toBe(1);
    expect(
      (
        await sql`SELECT count(*)::int AS count FROM outbox_events WHERE company_id=${f.actor.companyId} AND event_type='bootstrap.uat_customer_reviewer.reconciled'`.execute(
          db,
        )
      ).rows[0]!.count,
    ).toBe(1);
  });
  it('real re-login and Nest guards permit scoped reads, reject customer writes, wrong company and unrelated checker', async () => {
    const f = await uatFixture(db);
    await bootstrapUatAuthority(db, runtime, f.input, profile);
    const token = await login(f),
      checkerToken = await login(f, f.input.checkerUsername);
    class Infrastructure {}
    Global()(Infrastructure);
    Module({
      providers: [
        { provide: DATABASE, useValue: db },
        { provide: SERVER_CONFIG, useValue: config },
      ],
      exports: [DATABASE, SERVER_CONFIG],
    })(Infrastructure);
    class Application {}
    Module({
      imports: [Infrastructure, IdentityAccessModule, CustomerMasterModule],
      providers: [
        { provide: APP_GUARD, useExisting: AuthenticationGuard },
        { provide: APP_GUARD, useExisting: AuthorizationGuard },
      ],
    })(Application);
    const app = await NestFactory.create<NestFastifyApplication>(
      Application,
      new FastifyAdapter({ genReqId: () => randomUUID() }),
      { logger: false, abortOnError: false },
    );
    try {
      app.setGlobalPrefix('api/v1');
      app.useGlobalFilters(new HttpExceptionFilter());
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
      const headers = {
        authorization: `Bearer ${token}`,
        'x-company-id': f.actor.companyId,
        'idempotency-key': randomUUID(),
      };
      for (const url of ['/api/v1/customers', '/api/v1/customer-types']) {
        expect((await app.inject({ method: 'GET', url, headers })).statusCode).toBe(200);
        expect((await app.inject({ method: 'POST', url, headers, payload: {} })).statusCode).toBe(
          403,
        );
        expect(
          (
            await app.inject({
              method: 'PATCH',
              url: `${url}/${randomUUID()}`,
              headers,
              payload: {},
            })
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await app.inject({
              method: 'GET',
              url,
              headers: { ...headers, 'x-company-id': randomUUID() },
            })
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await app.inject({
              method: 'GET',
              url,
              headers: { ...headers, authorization: `Bearer ${checkerToken}` },
            })
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await app.inject({
              method: 'GET',
              url,
              headers: { ...headers, authorization: `Bearer ${f.token}` },
            })
          ).statusCode,
        ).toBe(401);
      }
      const before = await footprint(f.actor.companyId);
      expect(before.customers).toBe('0');
      expect(before.types).toBe('0');
    } finally {
      await app.close();
    }
  }, 30_000);
});
