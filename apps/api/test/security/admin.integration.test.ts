import { randomUUID } from 'node:crypto';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { createTestDatabase, TEST_IDS } from '@tbpsr/testing';
import { sql, type Transaction } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { IamAdministrationService } from '../../src/modules/identity-access/iam-administration.service.js';
import { MasterAdminService } from '../../src/modules/identity-access/master-admin.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

class FailingOutboxService extends OutboxService {
  override append(
    trx: Transaction<DatabaseSchema>,
    input: Parameters<OutboxService['append']>[1],
  ): Promise<string> {
    void trx;
    void input;
    return Promise.reject(new Error('injected outbox failure'));
  }
}

describe('F0-A tenant-scoped administration', () => {
  let db: Database;
  let close: () => Promise<void>;
  const audit = new AuditService();
  const idempotency = new IdempotencyService();
  const outbox = new OutboxService();
  let admin: MasterAdminService;
  let iam: IamAdministrationService;
  const otherCompanyId = '20000000-0000-4000-8000-000000000001';
  const actor: ActorContext = {
    userId: TEST_IDS.user,
    companyId: TEST_IDS.company,
    sessionId: randomUUID(),
    securityEpoch: 1,
    requestId: randomUUID(),
  };

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
    admin = new MasterAdminService(db, audit, idempotency, outbox);
    iam = new IamAdministrationService(db, audit, idempotency, outbox);
    await sql`INSERT INTO companies(id,code,name) VALUES (${TEST_IDS.company},'ADMIN','Admin Tenant'),(${otherCompanyId},'OTHER','Other Tenant')`.execute(
      db,
    );
    await sql`
      INSERT INTO users(id,company_id,username,account_status,active,created_by)
      VALUES (${TEST_IDS.user},${TEST_IDS.company},'owner','ACTIVE',true,${TEST_IDS.user}),
             (${TEST_IDS.otherUser},${otherCompanyId},'other-owner','ACTIVE',true,${TEST_IDS.otherUser})
    `.execute(db);
  }, 60_000);

  afterAll(async () => close());

  it('creates INVITED users idempotently, isolates companies, paginates, and enforces versions', async () => {
    const created = await admin.createUser(actor, 'create-user-1', {
      username: 'cashier',
      email: 'cashier@example.test',
    });
    const replay = await admin.createUser(actor, 'create-user-1', {
      username: 'cashier',
      email: 'cashier@example.test',
    });
    expect(replay).toEqual(created);
    expect(created).toMatchObject({ account_status: 'INVITED', active: true, version_no: 1 });
    const id = typeof created.id === 'string' ? created.id : '';
    await expect(admin.user(otherCompanyId, id)).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    await expect(
      admin.updateUser(actor, 'stale-user', id, 99, { email: 'wrong@example.test' }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(
      await admin.updateUser(actor, 'update-user', id, 1, { email: 'new@example.test' }),
    ).toMatchObject({ email: 'new@example.test', version_no: 2 });
    await admin.createUser(actor, 'create-user-2', { username: 'warehouse' });
    const page1 = await admin.users(TEST_IDS.company, { limit: 1 });
    const page2 = await admin.users(TEST_IDS.company, {
      limit: 10,
      ...(page1.next ? { cursor: page1.next } : {}),
    });
    expect(new Set([...page1.items, ...page2.items].map((row) => row.id)).size).toBe(
      page1.items.length + page2.items.length,
    );
    const evidence = await sql<{ users: number; audits: number; events: number; keys: number }>`
      SELECT (SELECT count(*)::int FROM users WHERE company_id=${TEST_IDS.company} AND username='cashier') AS users,
             (SELECT count(*)::int FROM audit_logs WHERE action='admin.user.created') AS audits,
             (SELECT count(*)::int FROM outbox_events WHERE event_type='admin.user.created') AS events,
             (SELECT count(*)::int FROM idempotency_keys WHERE scope='admin.user.create' AND key_value='create-user-1') AS keys
    `.execute(db);
    expect(evidence.rows[0]).toMatchObject({ users: 1, audits: 2, events: 2, keys: 1 });
  });

  it('manages role assignments, explicit scope history, and role permission replacement', async () => {
    const user = await admin.createUser(actor, 'iam-user', { username: 'auditor' });
    const role = await admin.createRole(actor, 'iam-role', {
      code: 'AUDITOR_TEST',
      name: 'Auditor test',
    });
    const userId = typeof user.id === 'string' ? user.id : '';
    const roleId = typeof role.id === 'string' ? role.id : '';
    const permission = await sql<{
      id: string;
    }>`SELECT id FROM permissions WHERE code='audit.read'`.execute(db);
    await iam.assignRole(actor, userId, 'role-assign', {
      role_id: roleId,
      effective_from: new Date().toISOString(),
    });
    await iam.assignScope(actor, userId, 'scope-assign', {
      scope_type: 'COMPANY',
      scope_id: TEST_IDS.company,
      effect: 'ALLOW',
    });
    await iam.replaceRolePermissions(actor, roleId, 'permission-set', 1, [
      { permission_id: permission.rows[0]!.id, effect: 'ALLOW' },
    ]);
    expect(await iam.userRoles(TEST_IDS.company, userId)).toEqual([
      expect.objectContaining({ role_id: roleId, active_now: true }),
    ]);
    const scopes = await iam.userScopes(TEST_IDS.company, userId);
    const direct = scopes.find((scope) => scope.source === 'USER');
    expect(direct).toMatchObject({ scope_type: 'COMPANY', effect: 'ALLOW' });
    if (typeof direct?.scope_key !== 'string') throw new Error('Direct scope key was not returned');
    await iam.revokeScope(actor, userId, direct.scope_key, 'scope-revoke');
    await iam.revokeRole(actor, userId, roleId, 'role-revoke');
    const ended = await sql<{
      effective_to: Date | null;
    }>`SELECT effective_to FROM user_roles WHERE user_id=${userId} AND role_id=${roleId}`.execute(
      db,
    );
    expect(ended.rows[0]?.effective_to).toBeInstanceOf(Date);
  });

  it('maintains approval policy and step versions without running approval workflows', async () => {
    const role = await admin.createRole(actor, 'approval-role', {
      code: 'APPROVER_TEST',
      name: 'Approver test',
    });
    const roleId = typeof role.id === 'string' ? role.id : '';
    const policy = await admin.createApprovalPolicy(actor, 'policy-create', {
      module: 'IDENTITY_ACCESS',
      action_code: 'USER_DEACTIVATE',
      scope_type: 'COMPANY',
      scope_id: null,
      condition_json: { reason_required: true },
      effective_from: new Date().toISOString(),
    });
    const policyId = typeof policy.id === 'string' ? policy.id : '';
    const step = await admin.createApprovalStep(actor, 'step-create', policyId, {
      step_no: 1,
      approver_role_id: roleId,
      min_approvals: 1,
      allow_self_approval: false,
    });
    const stepId = typeof step.id === 'string' ? step.id : '';
    expect(
      await admin.updateApprovalPolicy(actor, 'policy-update', policyId, 1, {
        condition_json: { reason_required: true, ticket_required: true },
      }),
    ).toMatchObject({ version_no: 2 });
    expect(
      await admin.updateApprovalStep(actor, 'step-update', policyId, stepId, 1, {
        sla_minutes: 60,
      }),
    ).toMatchObject({ version_no: 2, sla_minutes: 60 });
    await expect(
      admin.updateApprovalStep(actor, 'step-stale', policyId, stepId, 1, { sla_minutes: 30 }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(
      await admin.deactivateApprovalStep(actor, 'step-off', policyId, stepId, 2),
    ).toMatchObject({ active: false, version_no: 3 });
    expect(await admin.deactivateApprovalPolicy(actor, 'policy-off', policyId, 2)).toMatchObject({
      active: false,
      version_no: 3,
    });
  });

  it('rolls resource, audit, idempotency, and outbox back on an injected failure', async () => {
    const failing = new MasterAdminService(db, audit, idempotency, new FailingOutboxService());
    await expect(
      failing.createUser(actor, 'atomic-failure', { username: 'must-not-exist' }),
    ).rejects.toThrow('injected outbox failure');
    const result = await sql<{ users: number; audits: number; keys: number }>`
      SELECT (SELECT count(*)::int FROM users WHERE username='must-not-exist') AS users,
             (SELECT count(*)::int FROM audit_logs WHERE action='admin.user.created' AND after_json->>'username'='must-not-exist') AS audits,
             (SELECT count(*)::int FROM idempotency_keys WHERE key_value='atomic-failure') AS keys
    `.execute(db);
    expect(result.rows[0]).toMatchObject({ users: 0, audits: 0, keys: 0 });
  });

  it('keeps scoped list queries below the F0-A master endpoint budget', async () => {
    const durations: number[] = [];
    for (let index = 0; index < 30; index += 1) {
      const start = performance.now();
      await admin.users(TEST_IDS.company, { limit: 50 });
      durations.push(performance.now() - start);
    }
    durations.sort((a, b) => a - b);
    const p95 = durations[Math.ceil(durations.length * 0.95) - 1]!;
    expect(p95).toBeLessThan(500);
  });

  it('keeps ordinary F0-A commands below the command latency and failure-rate budget', async () => {
    const durations: number[] = [];
    let failures = 0;
    for (let index = 0; index < 20; index += 1) {
      const start = performance.now();
      try {
        await admin.createUser(actor, `command-performance-${index}`, {
          username: `performance-${index}`,
        });
      } catch {
        failures += 1;
      }
      durations.push(performance.now() - start);
    }
    durations.sort((a, b) => a - b);
    const p95 = durations[Math.ceil(durations.length * 0.95) - 1]!;
    expect(p95).toBeLessThan(1_500);
    expect(failures).toBe(0);
  });
});
