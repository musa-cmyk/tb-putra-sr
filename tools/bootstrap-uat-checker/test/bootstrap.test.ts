import { randomUUID } from 'node:crypto';
import type { Database } from '@tbpsr/database';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import * as evidence from '@tbpsr/database';
import { bootstrapUatChecker, CHECKER_PERMISSIONS } from '../src/bootstrap.js';
import { assertLocalUatTarget, loadUatCheckerConfig } from '../src/config.js';
import { config, password, uatFixture, checkerTestDatabase } from './fixtures.js';

describe('Explicit local UAT checker / DEC-F0A-OWNER-02', () => {
  let db: Database;
  let close: () => Promise<void>;
  beforeAll(async () => {
    ({ database: db, close } = await checkerTestDatabase());
  }, 60000);
  afterAll(async () => {
    await close();
  });
  it.each(['production', 'staging', 'test', ''])('refuses environment %s', (env) =>
    expect(() => assertLocalUatTarget(env, config.databaseUrl)).toThrow(),
  );
  it.each([
    'postgresql://x:y@remote.example/db',
    'https://localhost/db',
    'postgresql://x:y@localhost.evil/db',
  ])('refuses nonlocal target %s', (url) =>
    expect(() => assertLocalUatTarget('development', url)).toThrow(),
  );
  it('refuses a production Node runtime even with a development application label', () => {
    expect(() => assertLocalUatTarget('development', config.databaseUrl, 'production')).toThrow();
  });
  it('requires explicit local credentials before database access', () =>
    expect(() =>
      loadUatCheckerConfig({ APP_ENV: 'development', DATABASE_URL: config.databaseUrl }),
    ).toThrow());
  it('refuses an inactive company without creating checker authority', async () => {
    const f = await uatFixture(db, false);
    await sql`UPDATE companies SET active=false WHERE id=${f.actor.companyId}`.execute(db);
    await expect(bootstrapUatChecker(db, config, f.input)).rejects.toThrow(
      'Active approved company',
    );
    expect(
      (
        await sql`SELECT id FROM users WHERE company_id=${f.actor.companyId} AND username=${f.input.checkerUsername}`.execute(
          db,
        )
      ).rows,
    ).toHaveLength(0);
  });
  it('creates exact independent identity, role, scope and permission evidence', async () => {
    const f = await uatFixture(db);
    const result = f.checker!;
    expect(result.checker_user_id).not.toBe(f.actor.userId);
    const p = (
      await sql<{
        code: string;
        effect: string;
      }>`SELECT p.code,rp.effect FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE rp.company_id=${f.actor.companyId} AND rp.role_id=${result.role_id} ORDER BY p.code`.execute(
        db,
      )
    ).rows;
    expect(p).toEqual(CHECKER_PERMISSIONS.map((code) => ({ code, effect: 'ALLOW' })));
    const scopes = (
      await sql`SELECT scope_type,scope_id,effect FROM user_scopes WHERE company_id=${f.actor.companyId} AND user_id=${result.checker_user_id}`.execute(
        db,
      )
    ).rows;
    expect(scopes).toEqual([
      { scope_type: 'COMPANY', scope_id: f.actor.companyId, effect: 'ALLOW' },
    ]);
    expect(
      (
        await sql`SELECT id FROM audit_logs WHERE company_id=${f.actor.companyId} AND action='bootstrap.uat_checker.reconciled'`.execute(
          db,
        )
      ).rows,
    ).toHaveLength(1);
    expect(
      (
        await sql`SELECT id FROM outbox_events WHERE company_id=${f.actor.companyId} AND event_type='bootstrap.uat_checker.reconciled'`.execute(
          db,
        )
      ).rows,
    ).toHaveLength(1);
  });
  it('replays without duplicate evidence or revoking a fresh checker login', async () => {
    const f = await uatFixture(db);
    const login = await f.auth.login(
      f.actor.companyId,
      randomUUID(),
      'checker-test',
      randomUUID(),
      { username: f.input.checkerUsername, password, client_type: 'OPERATIONS_WEB' },
    );
    if ('error' in login || typeof login.data.access_token !== 'string')
      throw new Error('login failed');
    const result = await bootstrapUatChecker(db, config, f.input);
    expect(result.replayed).toBe(true);
    expect(result.reauthentication_required).toBe(false);
    await expect(
      f.auth.validateAccessToken(login.data.access_token, randomUUID()),
    ).resolves.toMatchObject({ userId: f.checker!.checker_user_id });
    expect(
      (
        await sql`SELECT id FROM audit_logs WHERE company_id=${f.actor.companyId} AND action='bootstrap.uat_checker.reconciled'`.execute(
          db,
        )
      ).rows,
    ).toHaveLength(1);
  });
  it('rejects credential and permission drift rather than repairing replay', async () => {
    const f = await uatFixture(db);
    await expect(
      bootstrapUatChecker(db, config, {
        ...f.input,
        checkerPassword: 'wrong-local-credential-123',
      }),
    ).rejects.toThrow();
    await sql`DELETE FROM role_permissions WHERE company_id=${f.actor.companyId} AND role_id=${f.checker!.role_id}`.execute(
      db,
    );
    await expect(bootstrapUatChecker(db, config, f.input)).rejects.toThrow('drift');
  });
  it('rejects maker identity before any write', async () => {
    const f = await uatFixture(db, false);
    await expect(
      bootstrapUatChecker(db, config, {
        ...f.input,
        checkerUsername: f.input.administratorUsername,
      }),
    ).rejects.toThrow('independent');
  });
  it('rejects DENY scope and preserves it', async () => {
    const f = await uatFixture(db);
    await sql`UPDATE user_scopes SET effect='DENY' WHERE company_id=${f.actor.companyId} AND user_id=${f.checker!.checker_user_id}`.execute(
      db,
    );
    await expect(bootstrapUatChecker(db, config, f.input)).rejects.toThrow('DENY');
  });
  it('preserves expired assignments while reconciling new effective authority', async () => {
    const f = await uatFixture(db, false);
    const role = randomUUID(),
      user = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES (${role},${f.actor.companyId},'CONVERSION_CHECKER','Conversion Checker',${f.actor.userId})`.execute(
      db,
    );
    const { hashPassword } = await import('@tbpsr/security');
    const hash = await hashPassword(password, config.password.pepper, config.password.pepperId);
    await sql`INSERT INTO users(id,company_id,username,password_hash,account_status,created_by) VALUES (${user},${f.actor.companyId},${f.input.checkerUsername},${hash},'ACTIVE',${f.actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,effective_to,created_by) VALUES (${f.actor.companyId},${user},${role},now()-interval '2 days',now()-interval '1 day',${f.actor.userId})`.execute(
      db,
    );
    const login = await f.auth.login(f.actor.companyId, randomUUID(), 'adoption', randomUUID(), {
      username: f.input.checkerUsername,
      password,
      client_type: 'OPERATIONS_WEB',
    });
    if ('error' in login || typeof login.data.access_token !== 'string')
      throw new Error('login failed');
    const result = await bootstrapUatChecker(db, config, f.input);
    expect(result.revoked_session_ids).toHaveLength(1);
    await expect(
      f.auth.validateAccessToken(login.data.access_token, randomUUID()),
    ).rejects.toMatchObject({ code: 'AUTH_SESSION_REVOKED' });
    expect(
      (
        await sql`SELECT effective_from FROM user_roles WHERE company_id=${f.actor.companyId} AND user_id=${user} AND role_id=${role}`.execute(
          db,
        )
      ).rows,
    ).toHaveLength(2);
  });
  it('serializes concurrent invocations into one identity and ceremony', async () => {
    const f = await uatFixture(db, false);
    const [a, b] = await Promise.all([
      bootstrapUatChecker(db, config, f.input),
      bootstrapUatChecker(db, config, f.input),
    ]);
    expect(a.checker_user_id).toBe(b.checker_user_id);
    expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
  });
  it('rolls identity, role, assignment, scope and evidence back on failure', async () => {
    const f = await uatFixture(db, false);
    const spy = vi
      .spyOn(evidence, 'appendOutboxEvent')
      .mockRejectedValueOnce(new Error('injected outbox failure'));
    try {
      await expect(bootstrapUatChecker(db, config, f.input)).rejects.toThrow('injected');
    } finally {
      spy.mockRestore();
    }
    expect(
      (
        await sql`SELECT id FROM users WHERE company_id=${f.actor.companyId} AND username=${f.input.checkerUsername}`.execute(
          db,
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await sql`SELECT id FROM roles WHERE company_id=${f.actor.companyId} AND code='CONVERSION_CHECKER'`.execute(
          db,
        )
      ).rows,
    ).toHaveLength(0);
  });
});
