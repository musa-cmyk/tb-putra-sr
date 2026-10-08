import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@tbpsr/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { purchasingFixture, type PurchasingFixture } from '../helpers/purchasing-native.fixture.js';
import {
  assertLocalApprovalSetup,
  setupUatApprovalPolicies,
} from '../../src/local-uat/approval-setup.js';
import { setupUatPurchasingConfig } from '../../src/local-uat/purchasing-config.js';
import {
  bootstrapUatAuthority,
  F4_UAT_PERMISSIONS,
} from '../../../../tools/bootstrap-uat-authority/src/bootstrap.js';
const config = {
  appEnv: 'development',
  databaseUrl: 'postgresql://fixture@localhost/isolated',
  nodeEnv: 'test',
};
describe('F4 explicit local-UAT ceremonies (isolated only)', () => {
  let test: Awaited<ReturnType<typeof createTestDatabase>>, f: PurchasingFixture;
  beforeAll(async () => {
    test = await createTestDatabase();
  }, 60_000);
  beforeEach(async () => {
    f = await purchasingFixture(
      {
        query: (query, values) => test.pglite.query<Record<string, unknown>>(query, values),
        connect: () =>
          Promise.resolve({
            query: (query, values) => test.pglite.query(query, values),
            release: () => {},
          }),
      },
      test.database,
    );
    const adminRole = randomUUID();
    await f.q(
      "INSERT INTO roles(id,company_id,code,name,system_role,created_by) VALUES($1,$2,'SYSTEM_ADMIN','System Admin',true,$3)",
      [adminRole, f.company, f.maker.userId],
    );
    await f.q(
      "INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES($1,$2,$3,now()-interval '1 day',$2)",
      [f.company, f.maker.userId, adminRole],
    );
    await f.q(
      "INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT $1,$2,id,'ALLOW',$3 FROM permissions WHERE code IN ('admin.approval_policy.create','admin.approval_policy.read')",
      [f.company, adminRole, f.maker.userId],
    );
  });
  afterAll(async () => {
    await test?.close();
  });
  it.each([
    ['production', 'postgresql://fixture@localhost/isolated', 'test'],
    ['development', 'postgresql://fixture@remote.invalid/isolated', 'test'],
    ['development', 'postgresql://fixture@localhost/isolated', 'production'],
  ])('rejects environment %s target %s', (env, url, node) =>
    expect(() => assertLocalApprovalSetup(env, url, node)).toThrow(),
  );
  it('local numbering setup creates only three explicit fixture formats and replays without evidence/session changes', async () => {
    await f.q('DELETE FROM document_sequences WHERE company_id=$1', [f.company]);
    const first = await setupUatPurchasingConfig(test.database, config, f.maker);
    const evidence = await f.q(
      'SELECT count(*)::int AS count FROM audit_logs WHERE company_id=$1',
      [f.company],
    );
    const second = await setupUatPurchasingConfig(test.database, config, f.maker);
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(
      (
        await f.q('SELECT count(*)::int AS count FROM document_sequences WHERE company_id=$1', [
          f.company,
        ])
      ).rows[0]!.count,
    ).toBe(3);
    expect(
      (await f.q('SELECT count(*)::int AS count FROM audit_logs WHERE company_id=$1', [f.company]))
        .rows,
    ).toEqual(evidence.rows);
    expect(
      (await f.q('SELECT status FROM user_sessions WHERE id=$1', [f.checker.sessionId])).rows[0]!
        .status,
    ).toBe('ACTIVE');
    expect(
      (
        await f.q(
          'SELECT count(*)::int AS count FROM purchasing_configurations WHERE company_id=$1',
          [f.company],
        )
      ).rows[0]!.count,
    ).toBe(0);
  });
  it('conflicting commercial sequence is rejected atomically with no configuration evidence', async () => {
    await expect(setupUatPurchasingConfig(test.database, config, f.maker)).rejects.toThrow(
      'Conflicting local Purchasing sequence',
    );
    expect(
      (
        await f.q(
          "SELECT count(*)::int AS count FROM audit_logs WHERE company_id=$1 AND action='uat.purchasing_config.completed'",
          [f.company],
        )
      ).rows[0]!.count,
    ).toBe(0);
  });
  it('authority is a non-system exact role and replay does not revoke a fresh checker session', async () => {
    const companyCode = (await f.q('SELECT code FROM companies WHERE id=$1', [f.company])).rows[0]!
        .code as string,
      username = (await f.q('SELECT username FROM users WHERE id=$1', [f.maker.userId])).rows[0]!
        .username as string;
    const first = await bootstrapUatAuthority(
      test.database,
      config,
      { companyCode, administratorUsername: username },
      'F4',
    );
    expect(first.reauthentication_required).toBe(true);
    const second = await bootstrapUatAuthority(
      test.database,
      config,
      { companyCode, administratorUsername: username },
      'F4',
    );
    expect(second.replayed).toBe(true);
    const roles = await f.q('SELECT system_role FROM roles WHERE id=$1', [first.role_id]);
    expect(roles.rows[0]!.system_role).toBe(false);
    const permissions = await f.q(
      'SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE rp.role_id=$1 ORDER BY p.code',
      [first.role_id],
    );
    expect(permissions.rows.map((row) => row.code)).toEqual([...F4_UAT_PERMISSIONS].sort());
    expect(
      (await f.q('SELECT status FROM user_sessions WHERE id=$1', [f.checker.sessionId])).rows[0]!
        .status,
    ).toBe('ACTIVE');
  });
  it('Purchasing policy setup preserves independent checker and rejects drift', async () => {
    // Remove only unreferenced isolated test policy fixtures, never operational data.
    await f.q('DELETE FROM approval_policy_steps WHERE company_id=$1', [f.company]);
    await f.q('DELETE FROM approval_policies WHERE company_id=$1', [f.company]);
    await f.q("UPDATE roles SET code='CONVERSION_CHECKER',name='Conversion Checker' WHERE id=$1", [
      f.checkerRole,
    ]);
    await f.q("UPDATE users SET password_hash='unusable-test-fixture' WHERE id=$1", [
      f.checker.userId,
    ]);
    const username = (await f.q('SELECT username FROM users WHERE id=$1', [f.checker.userId]))
      .rows[0]!.username as string;
    const first = await setupUatApprovalPolicies(
      test.database,
      config,
      f.maker,
      username,
      undefined,
      'F4',
    );
    const second = await setupUatApprovalPolicies(
      test.database,
      config,
      f.maker,
      username,
      undefined,
      'F4',
    );
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(
      (
        await f.q(
          "SELECT count(*)::int AS count FROM approval_policies WHERE company_id=$1 AND module='purchasing'",
          [f.company],
        )
      ).rows[0]!.count,
    ).toBe(4);
    await f.q('UPDATE approval_policy_steps SET allow_self_approval=true WHERE company_id=$1', [
      f.company,
    ]);
    await expect(
      setupUatApprovalPolicies(test.database, config, f.maker, username, undefined, 'F4'),
    ).rejects.toThrow();
  });
  it('config adopts only the exact local reason and replay creates no duplicate outbox', async () => {
    await f.q('DELETE FROM document_sequences WHERE company_id=$1', [f.company]);
    const reason = randomUUID();
    await f.q(
      "INSERT INTO reason_codes(id,company_id,module,code,name,created_by) VALUES($1,$2,'PURCHASING','LOCAL-UAT-PURCHASING','Local UAT Purchasing correction',$3)",
      [reason, f.company, f.maker.userId],
    );
    const first = await setupUatPurchasingConfig(test.database, config, f.maker);
    expect(first.reason_code_id).toBe(reason);
    const outbox = await f.q(
      'SELECT count(*)::int AS count FROM outbox_events WHERE company_id=$1',
      [f.company],
    );
    const second = await setupUatPurchasingConfig(test.database, config, f.maker);
    expect(second.reason_code_id).toBe(reason);
    expect(
      (
        await f.q('SELECT count(*)::int AS count FROM outbox_events WHERE company_id=$1', [
          f.company,
        ])
      ).rows,
    ).toEqual(outbox.rows);
    expect(
      (
        await f.q(
          "SELECT count(*)::int AS count FROM reason_codes WHERE company_id=$1 AND code='LOCAL-UAT-PURCHASING'",
          [f.company],
        )
      ).rows[0]!.count,
    ).toBe(1);
  });
  it('reason module drift fails before writing new sequences or evidence', async () => {
    await f.q('DELETE FROM document_sequences WHERE company_id=$1', [f.company]);
    await f.q(
      "INSERT INTO reason_codes(id,company_id,module,code,name,created_by) VALUES($1,$2,'INVENTORY','LOCAL-UAT-PURCHASING','Local UAT Purchasing correction',$3)",
      [randomUUID(), f.company, f.maker.userId],
    );
    await expect(setupUatPurchasingConfig(test.database, config, f.maker)).rejects.toThrow(
      'Conflicting local Purchasing reason',
    );
    expect(
      (
        await f.q('SELECT count(*)::int AS count FROM document_sequences WHERE company_id=$1', [
          f.company,
        ])
      ).rows[0]!.count,
    ).toBe(0);
  });
  it('outbox failure rolls back all local configuration and idempotency evidence', async () => {
    await f.q('DELETE FROM document_sequences WHERE company_id=$1', [f.company]);
    const spy = vi
      .spyOn(OutboxService.prototype, 'append')
      .mockRejectedValueOnce(new Error('Config outbox failure'));
    try {
      await expect(setupUatPurchasingConfig(test.database, config, f.maker)).rejects.toThrow(
        'Config outbox failure',
      );
    } finally {
      spy.mockRestore();
    }
    expect(
      (
        await f.q('SELECT count(*)::int AS count FROM document_sequences WHERE company_id=$1', [
          f.company,
        ])
      ).rows[0]!.count,
    ).toBe(0);
    expect(
      (
        await f.q(
          "SELECT count(*)::int AS count FROM reason_codes WHERE company_id=$1 AND code='LOCAL-UAT-PURCHASING'",
          [f.company],
        )
      ).rows[0]!.count,
    ).toBe(0);
    expect(
      (
        await f.q(
          "SELECT count(*)::int AS count FROM idempotency_keys WHERE company_id=$1 AND scope='LOCAL_UAT_PURCHASING_CONFIG'",
          [f.company],
        )
      ).rows[0]!.count,
    ).toBe(0);
  });
  it('company DENY prevents even administrative local configuration', async () => {
    await f.q(
      "INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES($1,$2,'COMPANY',$1,'DENY',$2)",
      [f.company, f.maker.userId],
    );
    await expect(setupUatPurchasingConfig(test.database, config, f.maker)).rejects.toThrow(
      'Current administrative authority is required',
    );
  });
});
