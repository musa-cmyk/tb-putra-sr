import { randomUUID } from 'node:crypto';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { createTestDatabase, TEST_IDS } from '@tbpsr/testing';
import { sql, type Transaction } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { IamAdministrationService } from '../../src/modules/identity-access/iam-administration.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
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
  const actorRoleId = '20000000-0000-4000-8000-000000000002';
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
    iam = new IamAdministrationService(db, new AccessPolicyService(db), audit, idempotency, outbox);
    await sql`INSERT INTO companies(id,code,name) VALUES (${TEST_IDS.company},'ADMIN','Admin Tenant'),(${otherCompanyId},'OTHER','Other Tenant')`.execute(
      db,
    );
    await sql`
      INSERT INTO users(id,company_id,username,account_status,active,created_by)
      VALUES (${TEST_IDS.user},${TEST_IDS.company},'owner','ACTIVE',true,${TEST_IDS.user}),
             (${TEST_IDS.otherUser},${otherCompanyId},'other-owner','ACTIVE',true,${TEST_IDS.otherUser})
    `.execute(db);
    await sql`
      INSERT INTO roles(id,company_id,code,name,system_role,created_by)
      VALUES (${actorRoleId},${TEST_IDS.company},'SYSTEM_ADMIN','System Administrator',true,${TEST_IDS.user})
    `.execute(db);
    await sql`
      INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${TEST_IDS.company},${TEST_IDS.user},${actorRoleId},now(),${TEST_IDS.user})
    `.execute(db);
    await sql`
      INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${TEST_IDS.company},${actorRoleId},id,'ALLOW',${TEST_IDS.user}
      FROM permissions
    `.execute(db);
    await sql`
      INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES (${TEST_IDS.company},${TEST_IDS.user},'COMPANY',${TEST_IDS.company},'ALLOW',${TEST_IDS.user})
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
    expect(await admin.role(TEST_IDS.company, roleId)).toMatchObject({
      id: roleId,
      permissions: [{ permission_id: permission.rows[0]!.id, code: 'audit.read', effect: 'ALLOW' }],
    });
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

  it('revokes affected sessions for remote role, scope, permission, and account-security changes', async () => {
    const user = await admin.createUser(actor, 'revocation-user', {
      username: 'remote-change-user',
    });
    const role = await admin.createRole(actor, 'revocation-role', {
      code: 'REMOTE_CHANGE_ROLE',
      name: 'Remote change role',
    });
    if (typeof user.id !== 'string' || typeof role.id !== 'string') {
      throw new Error('Administrative fixtures must return string identifiers.');
    }
    const userId = user.id;
    const roleId = role.id;
    const permission = await sql<{ id: string }>`
      SELECT id FROM permissions WHERE code='audit.read'
    `.execute(db);
    const sessionIds: string[] = [];
    const createSession = async () => {
      const sessionId = randomUUID();
      sessionIds.push(sessionId);
      await sql`
        INSERT INTO user_sessions(
          id,company_id,user_id,client_type,auth_time,last_seen_at,idle_expires_at,
          absolute_expires_at,csrf_token_hash,created_by
        ) VALUES (
          ${sessionId},${TEST_IDS.company},${userId},'OPERATIONS_WEB',now(),now(),
          now()+interval '1 hour',now()+interval '1 day',${'d'.repeat(64)},${TEST_IDS.user}
        )
      `.execute(db);
      return sessionId;
    };

    await createSession();
    await iam.assignRole(actor, userId, 'revoke-on-role-assign', {
      role_id: roleId,
      effective_from: new Date().toISOString(),
    });
    await createSession();
    await iam.replaceRolePermissions(actor, roleId, 'revoke-on-permission-change', 1, [
      { permission_id: permission.rows[0]!.id, effect: 'ALLOW' },
    ]);
    await createSession();
    await iam.revokeRole(actor, userId, roleId, 'revoke-on-role-revoke');
    await createSession();
    await iam.assignScope(actor, userId, 'revoke-on-scope-assign', {
      scope_type: 'COMPANY',
      scope_id: TEST_IDS.company,
      effect: 'ALLOW',
    });
    const scopes = await iam.userScopes(TEST_IDS.company, userId);
    const directScope = scopes.find((scope) => scope.source === 'USER');
    if (typeof directScope?.scope_key !== 'string') throw new Error('Direct scope key is missing');
    await createSession();
    await iam.revokeScope(actor, userId, directScope.scope_key, 'revoke-on-scope-revoke');
    await createSession();
    await admin.updateUser(actor, 'revoke-on-account-change', userId, 1, {
      email: 'changed@example.test',
    });

    const rows = await sql<{ id: string; status: string; revocation_reason: string | null }>`
      SELECT id,status,revocation_reason FROM user_sessions
      WHERE id=ANY(${sessionIds}::uuid[]) ORDER BY created_at,id
    `.execute(db);
    expect(rows.rows).toHaveLength(6);
    expect(rows.rows.every((row) => row.status === 'REVOKED')).toBe(true);
    expect(new Set(rows.rows.map((row) => row.revocation_reason))).toEqual(
      new Set([
        'ROLE_ASSIGNED',
        'ROLE_PERMISSIONS_CHANGED',
        'ROLE_REVOKED',
        'SCOPE_ASSIGNED',
        'SCOPE_REVOKED',
        'USER_SECURITY_CHANGED',
      ]),
    );
    const evidence = await sql<{ audits: number; events: number }>`
      SELECT
        (SELECT count(*)::int FROM audit_logs
          WHERE entity_id=ANY(${sessionIds}::uuid[]) AND action='auth.session.revoked') AS audits,
        (SELECT count(*)::int FROM outbox_events
          WHERE aggregate_id=ANY(${sessionIds}::uuid[]) AND event_type='security.session.revoked') AS events
    `.execute(db);
    expect(evidence.rows[0]).toEqual({ audits: 6, events: 6 });
  });

  it('rejects role delegation that would exceed the actor effective authority', async () => {
    const restrictedUserId = randomUUID();
    const targetUserId = randomUUID();
    const restrictedRoleId = randomUUID();
    const elevatedRoleId = randomUUID();
    const deniedBranchId = randomUUID();
    await sql`
      INSERT INTO users(id,company_id,username,account_status,active,created_by)
      VALUES (${restrictedUserId},${TEST_IDS.company},${`restricted-${restrictedUserId.slice(0, 8)}`},'ACTIVE',true,${TEST_IDS.user}),
             (${targetUserId},${TEST_IDS.company},${`target-${targetUserId.slice(0, 8)}`},'ACTIVE',true,${TEST_IDS.user})
    `.execute(db);
    await sql`
      INSERT INTO roles(id,company_id,code,name,created_by)
      VALUES (${restrictedRoleId},${TEST_IDS.company},${`RESTRICTED_${restrictedRoleId.slice(0, 8)}`},'Restricted delegator',${TEST_IDS.user}),
             (${elevatedRoleId},${TEST_IDS.company},${`ELEVATED_${elevatedRoleId.slice(0, 8)}`},'Elevated role',${TEST_IDS.user})
    `.execute(db);
    const permissions = await sql<{ id: string; code: string }>`
      SELECT id,code FROM permissions WHERE code IN ('admin.user_role.assign','audit.read')
    `.execute(db);
    const permissionByCode = new Map(permissions.rows.map((row) => [row.code, row.id]));
    await sql`
      INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${TEST_IDS.company},${restrictedUserId},${restrictedRoleId},now(),${TEST_IDS.user})
    `.execute(db);
    await sql`
      INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      VALUES
        (${TEST_IDS.company},${restrictedRoleId},${permissionByCode.get('admin.user_role.assign')!},'ALLOW',${TEST_IDS.user}),
        (${TEST_IDS.company},${elevatedRoleId},${permissionByCode.get('audit.read')!},'ALLOW',${TEST_IDS.user})
    `.execute(db);
    await sql`
      INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES (${TEST_IDS.company},${restrictedUserId},'COMPANY',${TEST_IDS.company},'ALLOW',${TEST_IDS.user})
    `.execute(db);
    await sql`
      INSERT INTO branches(id,company_id,code,name,address_json,created_by)
      VALUES (${deniedBranchId},${TEST_IDS.company},${`DENIED_${deniedBranchId.slice(0, 8)}`},'Denied branch','{}'::jsonb,${TEST_IDS.user})
    `.execute(db);
    await sql`
      INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES (${TEST_IDS.company},${restrictedUserId},'BRANCH',${deniedBranchId},'DENY',${TEST_IDS.user})
    `.execute(db);
    const restrictedActor: ActorContext = {
      ...actor,
      userId: restrictedUserId,
      sessionId: randomUUID(),
      requestId: randomUUID(),
    };
    await expect(
      iam.assignRole(restrictedActor, targetUserId, 'forbidden-elevation', {
        role_id: elevatedRoleId,
        effective_from: new Date().toISOString(),
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      iam.assignScope(restrictedActor, targetUserId, 'forbidden-broad-scope', {
        scope_type: 'COMPANY',
        scope_id: TEST_IDS.company,
        effect: 'ALLOW',
      }),
    ).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
    const evidence = await sql<{ assignments: number; keys: number }>`
      SELECT
        (SELECT count(*)::int FROM user_roles WHERE user_id=${targetUserId} AND role_id=${elevatedRoleId}) AS assignments,
        (SELECT count(*)::int FROM idempotency_keys WHERE key_value IN ('forbidden-elevation','forbidden-broad-scope')) AS keys
    `.execute(db);
    expect(evidence.rows[0]).toEqual({ assignments: 0, keys: 0 });
  });

  it('serializes and rejects removal of the last active SYSTEM_ADMIN', async () => {
    const delegatedUserId = randomUUID();
    const delegatedRoleId = randomUUID();
    await sql`
      INSERT INTO users(id,company_id,username,account_status,active,created_by)
      VALUES (${delegatedUserId},${TEST_IDS.company},${`delegated-${delegatedUserId.slice(0, 8)}`},'ACTIVE',true,${TEST_IDS.user})
    `.execute(db);
    await sql`
      INSERT INTO roles(id,company_id,code,name,created_by)
      VALUES (${delegatedRoleId},${TEST_IDS.company},${`DELEGATED_${delegatedRoleId.slice(0, 8)}`},'Delegated administrator',${TEST_IDS.user})
    `.execute(db);
    await sql`
      INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${TEST_IDS.company},${delegatedUserId},${delegatedRoleId},now(),${TEST_IDS.user})
    `.execute(db);
    await sql`
      INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${TEST_IDS.company},${delegatedRoleId},id,'ALLOW',${TEST_IDS.user} FROM permissions
    `.execute(db);
    await sql`
      INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES (${TEST_IDS.company},${delegatedUserId},'COMPANY',${TEST_IDS.company},'ALLOW',${TEST_IDS.user})
    `.execute(db);
    const delegatedActor: ActorContext = {
      ...actor,
      userId: delegatedUserId,
      sessionId: randomUUID(),
      requestId: randomUUID(),
    };
    await expect(
      admin.deactivateUser(delegatedActor, 'last-admin-user', TEST_IDS.user, 1),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await expect(
      iam.revokeRole(delegatedActor, TEST_IDS.user, actorRoleId, 'last-admin-role'),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const ownerScopes = await iam.userScopes(TEST_IDS.company, TEST_IDS.user);
    const companyAllow = ownerScopes.find(
      (scope) => scope.scope_type === 'COMPANY' && scope.effect === 'ALLOW',
    );
    if (typeof companyAllow?.scope_key !== 'string') {
      throw new Error('Protected SYSTEM_ADMIN company scope was not returned');
    }
    await expect(
      iam.revokeScope(
        delegatedActor,
        TEST_IDS.user,
        companyAllow.scope_key,
        'last-admin-company-scope',
      ),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await expect(
      iam.assignScope(delegatedActor, TEST_IDS.user, 'last-admin-company-deny', {
        scope_type: 'COMPANY',
        scope_id: TEST_IDS.company,
        effect: 'DENY',
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await expect(
      iam.replaceRolePermissions(delegatedActor, actorRoleId, 'last-admin-permissions', 1, []),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const target = await sql<{ active: boolean; active_assignment: boolean }>`
      SELECT u.active,
        EXISTS(SELECT 1 FROM user_roles ur WHERE ur.user_id=u.id AND ur.role_id=${actorRoleId}
          AND ur.effective_from<=now() AND (ur.effective_to IS NULL OR ur.effective_to>now())) AS active_assignment
      FROM users u WHERE u.id=${TEST_IDS.user}
    `.execute(db);
    expect(target.rows[0]).toEqual({ active: true, active_assignment: true });
    const retainedScope = await sql<{ retained: boolean; deny_count: number }>`
      SELECT
        EXISTS(SELECT 1 FROM user_scopes
          WHERE company_id=${TEST_IDS.company} AND user_id=${TEST_IDS.user}
            AND scope_type='COMPANY' AND scope_id=${TEST_IDS.company} AND effect='ALLOW') AS retained,
        (SELECT count(*)::int FROM user_scopes
          WHERE company_id=${TEST_IDS.company} AND user_id=${TEST_IDS.user}
            AND scope_type='COMPANY' AND scope_id=${TEST_IDS.company} AND effect='DENY') AS deny_count
    `.execute(db);
    expect(retainedScope.rows[0]).toEqual({ retained: true, deny_count: 0 });
  });

  it('serializes concurrent attempts that would remove both remaining SYSTEM_ADMIN users', async () => {
    const companyId = randomUUID();
    const managerId = randomUUID();
    const adminOneId = randomUUID();
    const adminTwoId = randomUUID();
    const systemRoleId = randomUUID();
    await sql`
      INSERT INTO companies(id,code,name)
      VALUES (${companyId},${`RACE-${companyId.slice(0, 8)}`},'Continuity race tenant')
    `.execute(db);
    await sql`
      INSERT INTO users(id,company_id,username,account_status,active,created_by)
      VALUES
        (${managerId},${companyId},${`manager-${managerId.slice(0, 8)}`},'ACTIVE',true,${managerId}),
        (${adminOneId},${companyId},${`admin-one-${adminOneId.slice(0, 8)}`},'ACTIVE',true,${managerId}),
        (${adminTwoId},${companyId},${`admin-two-${adminTwoId.slice(0, 8)}`},'ACTIVE',true,${managerId})
    `.execute(db);
    await sql`
      INSERT INTO roles(id,company_id,code,name,system_role,created_by)
      VALUES (${systemRoleId},${companyId},'SYSTEM_ADMIN','System Administrator',true,${managerId})
    `.execute(db);
    await sql`
      INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES
        (${companyId},${adminOneId},${systemRoleId},now(),${managerId}),
        (${companyId},${adminTwoId},${systemRoleId},now(),${managerId})
    `.execute(db);
    await sql`
      INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES
        (${companyId},${adminOneId},'COMPANY',${companyId},'ALLOW',${managerId}),
        (${companyId},${adminTwoId},'COMPANY',${companyId},'ALLOW',${managerId})
    `.execute(db);
    const raceActor: ActorContext = {
      userId: managerId,
      companyId,
      sessionId: randomUUID(),
      securityEpoch: 1,
      requestId: randomUUID(),
    };

    const settled = await Promise.allSettled([
      admin.deactivateUser(raceActor, `race-deactivate-${adminOneId}`, adminOneId, 1),
      iam.revokeRole(raceActor, adminTwoId, systemRoleId, `race-revoke-${adminTwoId}`),
    ]);
    expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(settled.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const rejected = settled.find((result) => result.status === 'rejected');
    expect(rejected && rejected.status === 'rejected' ? rejected.reason : null).toMatchObject({
      code: 'STATE_CONFLICT',
    });
    const usable = await sql<{ count: number }>`
      SELECT count(DISTINCT ur.user_id)::int AS count
      FROM user_roles ur
      JOIN roles r ON r.id=ur.role_id AND r.company_id=ur.company_id
      JOIN users u ON u.id=ur.user_id AND u.company_id=ur.company_id
      WHERE ur.company_id=${companyId} AND r.code='SYSTEM_ADMIN' AND r.system_role=true
        AND r.active=true AND u.active=true AND u.account_status='ACTIVE'
        AND ur.effective_from<=now() AND (ur.effective_to IS NULL OR ur.effective_to>now())
        AND EXISTS(SELECT 1 FROM user_scopes us
          WHERE us.company_id=${companyId} AND us.user_id=ur.user_id
            AND us.scope_type='COMPANY' AND us.scope_id=${companyId} AND us.effect='ALLOW')
    `.execute(db);
    expect(usable.rows[0]?.count).toBe(1);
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

  it('releases an expired idempotency key for a new request under the same lock scope', async () => {
    const expiredId = randomUUID();
    await sql`
      INSERT INTO idempotency_keys(
        id,company_id,scope,key_value,request_hash,response_code,response_json,expires_at,created_by
      ) VALUES (
        ${expiredId},${TEST_IDS.company},'EXPIRY_TEST','expired-reusable',${'a'.repeat(64)},
        200,'{"old":true}'::jsonb,now()-interval '1 second',${TEST_IDS.user}
      )
    `.execute(db);
    const claim = await db.transaction().execute(async (trx) => {
      const value = await idempotency.claim(trx, {
        companyId: TEST_IDS.company,
        actorId: TEST_IDS.user,
        scope: 'EXPIRY_TEST',
        key: 'expired-reusable',
        requestHash: idempotency.requestHash({ current: true }),
      });
      await idempotency.complete(trx, {
        id: value.id,
        actorId: TEST_IDS.user,
        responseCode: 200,
        responseJson: { current: true },
      });
      return value;
    });
    expect(claim).toMatchObject({ replay: false });
    expect(claim.id).not.toBe(expiredId);
    const rows = await sql<{ count: number }>`
      SELECT count(*)::int AS count FROM idempotency_keys
      WHERE company_id=${TEST_IDS.company} AND scope='EXPIRY_TEST' AND key_value='expired-reusable'
    `.execute(db);
    expect(rows.rows[0]?.count).toBe(1);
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
