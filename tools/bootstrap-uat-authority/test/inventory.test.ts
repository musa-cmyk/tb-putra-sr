import { randomUUID } from 'node:crypto';
import type { Database } from '@tbpsr/database';
import { sql, type KyselyPlugin } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  config,
  uatFixture,
  checkerTestDatabase,
  password,
} from '../../bootstrap-uat-checker/test/fixtures.js';
import {
  bootstrapUatAuthority,
  F1A_UAT_PERMISSIONS,
  F2A_UAT_PERMISSIONS,
} from '../src/bootstrap.js';

describe('F2-A explicit inventory authority boundary', () => {
  let db: Database;
  let close: () => Promise<void>;
  beforeAll(async () => {
    ({ database: db, close } = await checkerTestDatabase());
  }, 60000);
  afterAll(async () => close?.());
  const footprint = async (company: string) =>
    (
      await sql`SELECT
    (SELECT count(*) FROM roles WHERE company_id=${company}) AS roles,
    (SELECT count(*) FROM user_roles WHERE company_id=${company}) AS assignments,
    (SELECT count(*) FROM role_permissions WHERE company_id=${company}) AS permissions,
    (SELECT count(*) FROM audit_logs WHERE company_id=${company}) AS audits,
    (SELECT count(*) FROM outbox_events WHERE company_id=${company}) AS events`.execute(db)
    ).rows;

  it('adds exactly the non-system inventory role, preserving both SYSTEM_ADMIN and MASTER_DATA_ADMIN', async () => {
    const f = await uatFixture(db);
    const system = async () =>
      (
        await sql`SELECT to_jsonb(rp) AS permission FROM role_permissions rp JOIN roles r ON r.id=rp.role_id AND r.company_id=rp.company_id WHERE r.company_id=${f.actor.companyId} AND r.code='SYSTEM_ADMIN' ORDER BY permission_id`.execute(
          db,
        )
      ).rows;
    const before = await system();
    const result = await bootstrapUatAuthority(db, config, f.input, 'F2A');
    expect(result.reauthentication_required).toBe(true);
    expect(result.revoked_session_ids).toContain(f.actor.sessionId);
    expect(await system()).toEqual(before);
    const permissions = (
      await sql<{
        code: string;
      }>`SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE rp.company_id=${f.actor.companyId} AND rp.role_id=${result.role_id} AND rp.effect='ALLOW'`.execute(
        db,
      )
    ).rows
      .map((p) => p.code)
      .sort();
    expect(permissions).toEqual([...F2A_UAT_PERMISSIONS].sort());
    expect(permissions).not.toContain('approval.action.create');
    const master = (
      await sql<{
        code: string;
      }>`SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id JOIN roles r ON r.id=rp.role_id AND r.company_id=rp.company_id WHERE r.company_id=${f.actor.companyId} AND r.code='MASTER_DATA_ADMIN'`.execute(
        db,
      )
    ).rows
      .map((p) => p.code)
      .sort();
    expect(master).toEqual([...F1A_UAT_PERMISSIONS].sort());
    expect(
      (await sql`SELECT code,system_role,active FROM roles WHERE id=${result.role_id}`.execute(db))
        .rows[0],
    ).toEqual({ code: 'INVENTORY_OPERATOR', system_role: false, active: true });
    await expect(f.auth.validateAccessToken(f.token, randomUUID())).rejects.toMatchObject({
      code: 'AUTH_SESSION_REVOKED',
    });
    const login = await f.auth.login(
      f.actor.companyId,
      randomUUID(),
      'inventory-replay',
      randomUUID(),
      { username: f.input.administratorUsername, password, client_type: 'OPERATIONS_WEB' },
    );
    if ('error' in login || typeof login.data.access_token !== 'string')
      throw new Error('Fixture login failed');
    const token = login.data.access_token;
    const beforeReplay = await footprint(f.actor.companyId);
    expect(await bootstrapUatAuthority(db, config, f.input, 'F2A')).toEqual({
      ...result,
      replayed: true,
    });
    expect(await footprint(f.actor.companyId)).toEqual(beforeReplay);
    await expect(f.auth.validateAccessToken(token, randomUUID())).resolves.toMatchObject({
      userId: f.actor.userId,
    });
  });

  it('revokes a newly assigned maker even when the effective-assignment lookup returns no rows', async () => {
    const f = await uatFixture(db);
    const missedQueries = new Set<string>();
    const missedAssignmentLookup: KyselyPlugin = {
      transformQuery({ node, queryId }) {
        if (
          node.kind === 'RawNode' &&
          node.sqlFragments.join('').includes('SELECT DISTINCT user_id FROM user_roles')
        )
          missedQueries.add(queryId.queryId);
        return node;
      },
      transformResult({ result, queryId }) {
        return Promise.resolve(
          missedQueries.has(queryId.queryId) ? { ...result, rows: [] } : result,
        );
      },
    };
    const result = await bootstrapUatAuthority(
      db.withPlugin(missedAssignmentLookup),
      config,
      f.input,
      'F2A',
    );
    expect(missedQueries.size).toBe(1);
    expect(result.revoked_session_ids).toContain(f.actor.sessionId);
    await expect(f.auth.validateAccessToken(f.token, randomUUID())).rejects.toMatchObject({
      code: 'AUTH_SESSION_REVOKED',
    });
  });

  it.each([
    { ...config, appEnv: 'production' },
    { ...config, nodeEnv: 'production' },
    { ...config, databaseUrl: 'postgresql://test:test@remote.invalid/db' },
  ])('fails closed outside local development', async (runtime) => {
    await expect(
      bootstrapUatAuthority(
        db,
        runtime,
        { companyCode: 'unused', administratorUsername: 'unused' },
        'F2A',
      ),
    ).rejects.toThrow();
  });

  it('preserves an explicit inventory permission DENY and writes no partial authority', async () => {
    const f = await uatFixture(db);
    const role = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES (${role},${f.actor.companyId},'INV-DENY','Inventory deny',${f.actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES (${f.actor.companyId},${f.actor.userId},${role},now(),${f.actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.actor.companyId},${role},id,'DENY',${f.actor.userId} FROM permissions WHERE code='inventory.adjustment.post'`.execute(
      db,
    );
    const before = await footprint(f.actor.companyId);
    await expect(bootstrapUatAuthority(db, config, f.input, 'F2A')).rejects.toThrow('DENY');
    expect(await footprint(f.actor.companyId)).toEqual(before);
  });
});
