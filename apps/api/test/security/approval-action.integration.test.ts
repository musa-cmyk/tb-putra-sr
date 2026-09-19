import { randomUUID } from 'node:crypto';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { createTestDatabase } from '@tbpsr/testing';
import { sql, type Transaction } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { AppError } from '../../src/common/contracts.js';
import { ApprovalActionService } from '../../src/modules/approvals/approval-action.service.js';
import type {
  ApprovalAdapterContext,
  ApprovalSubjectActivationResult,
  ApprovalSubjectAdapter,
  ApprovalSubjectState,
} from '../../src/modules/approvals/approval-subject-adapter.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

const companyId = '50000000-0000-4000-8000-000000000001';
const otherCompanyId = '50000000-0000-4000-8000-000000000002';
const makerId = '50000000-0000-4000-8000-000000000003';
const approverOneId = '50000000-0000-4000-8000-000000000004';
const approverTwoId = '50000000-0000-4000-8000-000000000005';
const approverThreeId = '50000000-0000-4000-8000-000000000006';
const wrongRoleUserId = '50000000-0000-4000-8000-000000000007';
const noPermissionUserId = '50000000-0000-4000-8000-000000000008';
const otherUserId = '50000000-0000-4000-8000-000000000009';
const checkerOneRoleId = '50000000-0000-4000-8000-000000000010';
const checkerTwoRoleId = '50000000-0000-4000-8000-000000000011';
const wrongRoleId = '50000000-0000-4000-8000-000000000012';
const noPermissionRoleId = '50000000-0000-4000-8000-000000000013';
const denyRoleId = '50000000-0000-4000-8000-000000000014';
const policyId = '50000000-0000-4000-8000-000000000015';
const subjectType = 'test.approval_subject';
const actionCode = 'test.approval_subject.change';

interface TestSubject extends ApprovalSubjectState {
  data: { label: string };
}

interface StepInput {
  roleId: string;
  minApprovals?: number;
  allowSelfApproval?: boolean;
  slaMinutes?: number | null;
}

interface Fixture {
  db: Database;
  close: () => Promise<void>;
  adapter: ActionSubjectAdapter;
  service: ApprovalActionService;
  actors: {
    one: ActorContext;
    two: ActorContext;
    three: ActorContext;
    wrongRole: ActorContext;
    noPermission: ActorContext;
    otherCompany: ActorContext;
  };
}

function jsonObject(value: JsonValue): Record<string, JsonValue> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected JSON object');
  }
  return value;
}

class ActionSubjectAdapter implements ApprovalSubjectAdapter {
  readonly subjectType = subjectType;
  readonly module = 'test';
  readonly supportedActionCodes = [actionCode] as const;
  readonly requiresSubjectVersion = true;
  failActivation = false;
  denyRead = false;

  makerPermission(): string {
    return 'approval.request.read';
  }

  supportsPayloadSchemaVersion(_actionCode: string, schemaVersion: number): boolean {
    return schemaVersion === 1;
  }

  async readSubject(
    transaction: Transaction<DatabaseSchema>,
    input: { actor: ActorContext; subjectId: string; actionCode: string },
  ): Promise<ApprovalSubjectState | null> {
    void input.actionCode;
    const result = await sql<{ company_id: string; version_no: number; label: string }>`
      SELECT company_id, version_no, label
      FROM test_approval_subjects
      WHERE company_id=${input.actor.companyId} AND id=${input.subjectId}
    `.execute(transaction);
    const row = result.rows[0];
    return row
      ? {
          companyId: row.company_id,
          versionNo: row.version_no,
          scope: { scopeType: 'COMPANY', scopeId: row.company_id },
          data: { label: row.label },
        }
      : null;
  }

  authorizeSubjectRead(_context: ApprovalAdapterContext): Promise<boolean> {
    void _context;
    return Promise.resolve(!this.denyRead);
  }

  canonicalizeProposal(_context: ApprovalAdapterContext, proposal: unknown): Promise<JsonValue> {
    void _context;
    return Promise.resolve(proposal as JsonValue);
  }

  validateProposal(
    _context: ApprovalAdapterContext,
    proposal: JsonValue,
    schemaVersion: number,
  ): Promise<void> {
    void _context;
    const record = jsonObject(proposal);
    if (schemaVersion !== 1 || typeof record.label !== 'string' || record.label.length === 0) {
      throw new AppError(409, 'STATE_CONFLICT', 'Stored proposal is invalid');
    }
    return Promise.resolve();
  }

  matchesPolicyCondition(): Promise<boolean> {
    return Promise.resolve(true);
  }

  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    return Promise.resolve({ label: (context.subject as TestSubject).data.label });
  }

  renderSafeProposedChange(
    _context: ApprovalAdapterContext,
    proposal: JsonValue,
  ): Promise<JsonValue> {
    void _context;
    return Promise.resolve(proposal);
  }

  async acquireSubjectLock(context: ApprovalAdapterContext): Promise<void> {
    await sql`
      SELECT id FROM test_approval_subjects
      WHERE company_id=${context.actor.companyId} AND id=${context.subjectId}
      FOR UPDATE
    `.execute(context.transaction);
  }

  async activateApprovedProposal(
    context: ApprovalAdapterContext,
    proposal: JsonValue,
    _schemaVersion: number,
  ): Promise<ApprovalSubjectActivationResult> {
    void _schemaVersion;
    const record = jsonObject(proposal);
    const label = record.label;
    if (typeof label !== 'string') throw new Error('Invalid test proposal');
    const before = (context.subject as TestSubject).data.label;
    await sql`
      UPDATE test_approval_subjects
      SET label=${label}, version_no=version_no+1
      WHERE company_id=${context.actor.companyId} AND id=${context.subjectId}
    `.execute(context.transaction);
    if (this.failActivation) throw new Error('Injected adapter activation failure');
    const subject: TestSubject = {
      companyId: context.actor.companyId,
      versionNo: (context.subject.versionNo ?? 0) + 1,
      scope: { scopeType: 'COMPANY', scopeId: context.actor.companyId },
      data: { label },
    };
    return {
      subject,
      safeResult: { label, version_no: subject.versionNo },
      audit: {
        action: 'test.approval_subject.changed',
        before: { label: before },
        after: { label },
      },
      event: {
        aggregateType: 'test.approval_subject',
        aggregateId: context.subjectId,
        eventType: 'test.approval_subject.changed',
        payload: { subject_id: context.subjectId, version_no: subject.versionNo ?? 0 },
      },
    };
  }
}

function actor(userId: string, sessionId: string, tenantId = companyId): ActorContext {
  return {
    userId,
    companyId: tenantId,
    sessionId,
    securityEpoch: 1,
    requestId: randomUUID(),
  };
}

async function createFixture(): Promise<Fixture> {
  const { database: db, close } = await createTestDatabase();
  await sql`
    CREATE TABLE test_approval_subjects(
      id uuid PRIMARY KEY,
      company_id uuid NOT NULL,
      version_no integer NOT NULL,
      label text NOT NULL
    )
  `.execute(db);
  await sql`
    INSERT INTO companies(id, code, name)
    VALUES (${companyId}, 'ACT', 'Action Tenant'),
           (${otherCompanyId}, 'ACT2', 'Other Action Tenant')
  `.execute(db);
  await sql`
    INSERT INTO users(id, company_id, username, account_status, active, created_by)
    VALUES (${makerId}, ${companyId}, 'maker', 'ACTIVE', true, ${makerId}),
           (${approverOneId}, ${companyId}, 'approver-one', 'ACTIVE', true, ${makerId}),
           (${approverTwoId}, ${companyId}, 'approver-two', 'ACTIVE', true, ${makerId}),
           (${approverThreeId}, ${companyId}, 'approver-three', 'ACTIVE', true, ${makerId}),
           (${wrongRoleUserId}, ${companyId}, 'wrong-role', 'ACTIVE', true, ${makerId}),
           (${noPermissionUserId}, ${companyId}, 'no-permission', 'ACTIVE', true, ${makerId}),
           (${otherUserId}, ${otherCompanyId}, 'other-company', 'ACTIVE', true, ${otherUserId})
  `.execute(db);
  const sessions = [
    [approverOneId, randomUUID(), companyId],
    [approverTwoId, randomUUID(), companyId],
    [approverThreeId, randomUUID(), companyId],
    [wrongRoleUserId, randomUUID(), companyId],
    [noPermissionUserId, randomUUID(), companyId],
    [otherUserId, randomUUID(), otherCompanyId],
  ] as const;
  for (const [userId, sessionId, tenantId] of sessions) {
    await sql`
      INSERT INTO user_sessions(
        id, company_id, user_id, status, client_type, auth_time, last_seen_at,
        idle_expires_at, absolute_expires_at, csrf_token_hash, created_by
      ) VALUES (
        ${sessionId}, ${tenantId}, ${userId}, 'ACTIVE', 'OPERATIONS_WEB', now(), now(),
        now()+interval '1 hour', now()+interval '1 day', ${'0'.repeat(64)}, ${userId}
      )
    `.execute(db);
  }
  await sql`
    INSERT INTO roles(id, company_id, code, name, created_by)
    VALUES (${checkerOneRoleId}, ${companyId}, 'CHECKER_ONE', 'Checker one', ${makerId}),
           (${checkerTwoRoleId}, ${companyId}, 'CHECKER_TWO', 'Checker two', ${makerId}),
           (${wrongRoleId}, ${companyId}, 'WRONG_ROLE', 'Wrong role', ${makerId}),
           (${noPermissionRoleId}, ${companyId}, 'NO_PERMISSION', 'No permission', ${makerId}),
           (${denyRoleId}, ${companyId}, 'ACTION_DENY', 'Action deny', ${makerId})
  `.execute(db);
  await sql`
    INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
    VALUES (${companyId},${approverOneId},${checkerOneRoleId},now()-interval '1 minute',${makerId}),
           (${companyId},${approverTwoId},${checkerOneRoleId},now()-interval '1 minute',${makerId}),
           (${companyId},${approverThreeId},${checkerTwoRoleId},now()-interval '1 minute',${makerId}),
           (${companyId},${wrongRoleUserId},${wrongRoleId},now()-interval '1 minute',${makerId}),
           (${companyId},${noPermissionUserId},${noPermissionRoleId},now()-interval '1 minute',${makerId})
  `.execute(db);
  await sql`
    INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
    SELECT ${companyId}, role_id, permission.id, 'ALLOW', ${makerId}
    FROM (VALUES (${checkerOneRoleId}::uuid),(${checkerTwoRoleId}::uuid),(${wrongRoleId}::uuid)) AS roles(role_id)
    CROSS JOIN permissions permission
    WHERE permission.code='approval.action.create'
  `.execute(db);
  for (const userId of [
    approverOneId,
    approverTwoId,
    approverThreeId,
    wrongRoleUserId,
    noPermissionUserId,
  ]) {
    await sql`
      INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES (${companyId},${userId},'COMPANY',${companyId},'ALLOW',${makerId})
    `.execute(db);
  }
  await sql`
    INSERT INTO approval_policies(
      id,company_id,module,action_code,scope_type,scope_id,condition_json,
      effective_from,created_by
    ) VALUES (
      ${policyId},${companyId},'test',${actionCode},'COMPANY',${companyId},'{}'::jsonb,
      now()-interval '1 minute',${makerId}
    )
  `.execute(db);

  const adapter = new ActionSubjectAdapter();
  const registry = new ApprovalSubjectAdapterRegistry();
  registry.register(adapter);
  const service = new ApprovalActionService(
    db,
    registry,
    new AccessPolicyService(db),
    new IdempotencyService(),
    new AuditService(),
    new OutboxService(),
  );
  return {
    db,
    close,
    adapter,
    service,
    actors: {
      one: actor(approverOneId, sessions[0][1]),
      two: actor(approverTwoId, sessions[1][1]),
      three: actor(approverThreeId, sessions[2][1]),
      wrongRole: actor(wrongRoleUserId, sessions[3][1]),
      noPermission: actor(noPermissionUserId, sessions[4][1]),
      otherCompany: actor(otherUserId, sessions[5][1], otherCompanyId),
    },
  };
}

async function seedRequest(
  fixture: Fixture,
  input: {
    steps?: StepInput[];
    requestedBy?: string;
    expiresAt?: string | null;
    currentRoleId?: string;
  } = {},
): Promise<{ requestId: string; subjectId: string }> {
  const requestId = randomUUID();
  const subjectId = randomUUID();
  const steps = input.steps ?? [{ roleId: checkerOneRoleId }];
  const first = steps[0]!;
  const snapshot: JsonValue = {
    approval_policy_id: policyId,
    approval_policy_version_no: 1,
    module: 'test',
    action_code: actionCode,
    scope_type: 'COMPANY',
    scope_id: companyId,
    matched_conditions: {},
    effective_from: '2026-09-01T00:00:00.000Z',
    effective_to: null,
    expires_after_minutes: null,
    steps: steps.map((step, index) => ({
      step_no: index + 1,
      approver_role_id: step.roleId,
      min_approvals: step.minApprovals ?? 1,
      allow_self_approval: step.allowSelfApproval ?? false,
      sla_minutes: step.slaMinutes ?? null,
    })),
  };
  await sql`
    INSERT INTO test_approval_subjects(id,company_id,version_no,label)
    VALUES (${subjectId},${companyId},1,'Before')
  `.execute(fixture.db);
  await sql`
    INSERT INTO approval_requests(
      id,company_id,document_no,status,created_by,updated_by,
      approval_policy_id,approval_policy_version_no,policy_snapshot_json,
      subject_type,subject_id,subject_version_no,action_code,scope_type,scope_id,
      proposed_payload_json,payload_schema_version,payload_hash,requested_by,requested_at,
      current_step_no,current_approver_role_id,step_started_at,sla_due_at,expires_at,correlation_id
    ) VALUES (
      ${requestId},${companyId},${`APR-${requestId}`},'PENDING',${makerId},${makerId},
      ${policyId},1,${JSON.stringify(snapshot)}::jsonb,${subjectType},${subjectId},1,
      ${actionCode},'COMPANY',${companyId},'{"label":"After"}'::jsonb,1,${'a'.repeat(64)},
      ${input.requestedBy ?? makerId},now()-interval '1 minute',1,
      ${input.currentRoleId ?? first.roleId},now()-interval '1 minute',NULL,
      ${input.expiresAt ?? null},${randomUUID()}
    )
  `.execute(fixture.db);
  return { requestId, subjectId };
}

async function counts(db: Database, requestId: string) {
  const result = await sql<{
    actions: number;
    approval_audits: number;
    subject_audits: number;
    approval_events: number;
    subject_events: number;
    keys: number;
  }>`
    SELECT
      (SELECT count(*)::int FROM approval_actions WHERE approval_request_id=${requestId}) AS actions,
      (SELECT count(*)::int FROM audit_logs WHERE entity_id=${requestId} AND action LIKE 'approval.action.%') AS approval_audits,
      (SELECT count(*)::int FROM audit_logs WHERE entity_type=${subjectType}) AS subject_audits,
      (SELECT count(*)::int FROM outbox_events WHERE aggregate_id=${requestId} AND event_type='approval.action.recorded') AS approval_events,
      (SELECT count(*)::int FROM outbox_events WHERE aggregate_type=${subjectType}) AS subject_events,
      (SELECT count(*)::int FROM idempotency_keys WHERE scope='F0B.CTL-03') AS keys
  `.execute(db);
  return result.rows[0]!;
}

async function subject(db: Database, subjectId: string) {
  const result = await sql<{ label: string; version_no: number }>`
    SELECT label,version_no FROM test_approval_subjects WHERE id=${subjectId}
  `.execute(db);
  return result.rows[0]!;
}

describe('F0-B.4 CTL-03 — AC-CMD-14-01..04 and AC-APR-01-03..05', () => {
  let fixture: Fixture;

  beforeEach(async () => {
    fixture = await createFixture();
  }, 60_000);

  afterEach(async () => {
    if (fixture) await fixture.close();
  });

  it('commits single-step final approval, subject activation, audit, outbox, and idempotency atomically', async () => {
    const seeded = await seedRequest(fixture);
    const result = await fixture.service.record(
      fixture.actors.one,
      seeded.requestId,
      'approve-one',
      {
        action: 'APPROVE',
        expectedVersion: 1,
      },
    );
    expect(result).toMatchObject({
      action: { action: 'APPROVE', request_version_before: 1, request_version_after: 2 },
      approval: { status: 'APPROVED', version_no: 2, current_approver_role_id: null },
      subject: { label: 'After', version_no: 2 },
    });
    expect(await subject(fixture.db, seeded.subjectId)).toEqual({ label: 'After', version_no: 2 });
    expect(await counts(fixture.db, seeded.requestId)).toEqual({
      actions: 1,
      approval_audits: 1,
      subject_audits: 1,
      approval_events: 1,
      subject_events: 1,
      keys: 1,
    });
  });

  it('supports min_approvals and advances ordered multi-step policy before final activation', async () => {
    const seeded = await seedRequest(fixture, {
      steps: [
        { roleId: checkerOneRoleId, minApprovals: 2 },
        { roleId: checkerTwoRoleId, minApprovals: 1, slaMinutes: 15 },
      ],
    });
    const partial = await fixture.service.record(fixture.actors.one, seeded.requestId, 'partial', {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    expect(partial.approval).toMatchObject({
      status: 'IN_REVIEW',
      version_no: 2,
      current_step_no: 1,
      current_approver_role_id: checkerOneRoleId,
    });
    expect(await subject(fixture.db, seeded.subjectId)).toEqual({ label: 'Before', version_no: 1 });
    const advanced = await fixture.service.record(fixture.actors.two, seeded.requestId, 'advance', {
      action: 'APPROVE',
      expectedVersion: 2,
    });
    expect(advanced.approval).toMatchObject({
      status: 'IN_REVIEW',
      version_no: 3,
      current_step_no: 2,
      current_approver_role_id: checkerTwoRoleId,
    });
    expect(advanced.approval.sla_due_at).not.toBeNull();
    const final = await fixture.service.record(fixture.actors.three, seeded.requestId, 'final', {
      action: 'APPROVE',
      expectedVersion: 3,
    });
    expect(final.approval).toMatchObject({ status: 'APPROVED', version_no: 4 });
    expect(await subject(fixture.db, seeded.subjectId)).toEqual({ label: 'After', version_no: 2 });
  });

  it('rolls back action, subject, request, audit, outbox, and idempotency when adapter activation fails', async () => {
    const seeded = await seedRequest(fixture);
    fixture.adapter.failActivation = true;
    await expect(
      fixture.service.record(fixture.actors.one, seeded.requestId, 'adapter-failure', {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).rejects.toThrow('Injected adapter activation failure');
    expect(await subject(fixture.db, seeded.subjectId)).toEqual({ label: 'Before', version_no: 1 });
    expect(await counts(fixture.db, seeded.requestId)).toEqual({
      actions: 0,
      approval_audits: 0,
      subject_audits: 0,
      approval_events: 0,
      subject_events: 0,
      keys: 0,
    });
  });

  it('rejects stale approval and subject versions without partial effects', async () => {
    const staleRequest = await seedRequest(fixture);
    await expect(
      fixture.service.record(fixture.actors.one, staleRequest.requestId, 'stale-request', {
        action: 'APPROVE',
        expectedVersion: 2,
      }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    const staleSubject = await seedRequest(fixture);
    await sql`
      UPDATE test_approval_subjects SET version_no=2 WHERE id=${staleSubject.subjectId}
    `.execute(fixture.db);
    await expect(
      fixture.service.record(fixture.actors.one, staleSubject.requestId, 'stale-subject', {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect((await counts(fixture.db, staleRequest.requestId)).actions).toBe(0);
    expect((await counts(fixture.db, staleSubject.requestId)).actions).toBe(0);
  });

  it('fails wrong role, missing permission, explicit permission DENY, wrong scope/company, and self-approval closed', async () => {
    const wrongRole = await seedRequest(fixture);
    await expect(
      fixture.service.record(fixture.actors.wrongRole, wrongRole.requestId, 'wrong-role', {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const noPermission = await seedRequest(fixture, {
      currentRoleId: noPermissionRoleId,
      steps: [{ roleId: noPermissionRoleId }],
    });
    await expect(
      fixture.service.record(fixture.actors.noPermission, noPermission.requestId, 'no-permission', {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await sql`
      INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${companyId},${approverOneId},${denyRoleId},now()-interval '1 minute',${makerId})
    `.execute(fixture.db);
    await sql`
      INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${companyId},${denyRoleId},id,'DENY',${makerId}
      FROM permissions WHERE code='approval.action.create'
    `.execute(fixture.db);
    const denied = await seedRequest(fixture);
    await expect(
      fixture.service.record(fixture.actors.one, denied.requestId, 'explicit-deny', {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await sql`DELETE FROM user_roles WHERE user_id=${approverOneId} AND role_id=${denyRoleId}`.execute(
      fixture.db,
    );
    await sql`DELETE FROM role_permissions WHERE role_id=${denyRoleId}`.execute(fixture.db);
    await sql`
      INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES (${companyId},${approverOneId},'COMPANY',${companyId},'DENY',${makerId})
    `.execute(fixture.db);
    const wrongScope = await seedRequest(fixture);
    await expect(
      fixture.service.record(fixture.actors.one, wrongScope.requestId, 'wrong-scope', {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
    await expect(
      fixture.service.record(fixture.actors.otherCompany, wrongScope.requestId, 'wrong-company', {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });

    await sql`DELETE FROM user_scopes WHERE user_id=${approverOneId} AND effect='DENY'`.execute(
      fixture.db,
    );
    const self = await seedRequest(fixture, { requestedBy: approverOneId });
    await expect(
      fixture.service.record(fixture.actors.one, self.requestId, 'self-approval', {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await counts(fixture.db, self.requestId)).actions).toBe(0);

    const hidden = await seedRequest(fixture);
    fixture.adapter.denyRead = true;
    await expect(
      fixture.service.record(fixture.actors.one, hidden.requestId, 'hidden-subject', {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    fixture.adapter.denyRead = false;
    const denial = await sql<{ count: number }>`
      SELECT count(*)::int AS count FROM audit_logs
      WHERE entity_id IN (${self.requestId},${hidden.requestId}) AND action='approval.action.denied'
    `.execute(fixture.db);
    expect(denial.rows[0]?.count).toBe(2);
  });

  it('fails closed when the checker session has been revoked', async () => {
    const seeded = await seedRequest(fixture);
    await sql`
      UPDATE user_sessions
      SET status='REVOKED', revoked_at=now(), revoked_by=${makerId},
          revocation_reason='SECURITY_CHANGE', security_epoch=security_epoch+1,
          version_no=version_no+1, updated_at=now(), updated_by=${makerId}
      WHERE company_id=${companyId} AND id=${fixture.actors.one.sessionId}
    `.execute(fixture.db);

    await expect(
      fixture.service.record(fixture.actors.one, seeded.requestId, 'revoked-session', {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });

    expect(await counts(fixture.db, seeded.requestId)).toMatchObject({
      actions: 0,
      subject_audits: 0,
      approval_events: 0,
      subject_events: 0,
      keys: 0,
    });
    expect(await subject(fixture.db, seeded.subjectId)).toEqual({ label: 'Before', version_no: 1 });
  });

  it('requires comments and leaves subjects unchanged for reject, return, and cancel', async () => {
    const rejected = await seedRequest(fixture);
    await expect(
      fixture.service.record(fixture.actors.one, rejected.requestId, 'reject-no-comment', {
        action: 'REJECT',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const rejectResult = await fixture.service.record(
      fixture.actors.one,
      rejected.requestId,
      'reject',
      {
        action: 'REJECT',
        comment: 'Not acceptable',
        expectedVersion: 1,
      },
    );
    expect(rejectResult.approval.status).toBe('REJECTED');
    expect(await subject(fixture.db, rejected.subjectId)).toEqual({
      label: 'Before',
      version_no: 1,
    });

    const returned = await seedRequest(fixture);
    await expect(
      fixture.service.record(fixture.actors.one, returned.requestId, 'return-no-comment', {
        action: 'RETURN',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(
      (
        await fixture.service.record(fixture.actors.one, returned.requestId, 'return', {
          action: 'RETURN',
          comment: 'Revise proposal',
          expectedVersion: 1,
        })
      ).approval.status,
    ).toBe('RETURNED');
    expect(await subject(fixture.db, returned.subjectId)).toEqual({
      label: 'Before',
      version_no: 1,
    });

    const cancelled = await seedRequest(fixture);
    expect(
      (
        await fixture.service.record(fixture.actors.one, cancelled.requestId, 'cancel', {
          action: 'CANCEL',
          expectedVersion: 1,
        })
      ).approval.status,
    ).toBe('CANCELLED');
    expect(await subject(fixture.db, cancelled.subjectId)).toEqual({
      label: 'Before',
      version_no: 1,
    });
    await expect(
      fixture.service.record(fixture.actors.two, cancelled.requestId, 'after-terminal', {
        action: 'APPROVE',
        expectedVersion: 2,
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });

  it('replays an identical idempotency key and rejects a changed body without duplicate evidence', async () => {
    const seeded = await seedRequest(fixture);
    const command = { action: 'APPROVE' as const, expectedVersion: 1 };
    const first = await fixture.service.record(
      fixture.actors.one,
      seeded.requestId,
      'replay',
      command,
    );
    const replay = await fixture.service.record(
      fixture.actors.one,
      seeded.requestId,
      'replay',
      command,
    );
    expect(replay).toEqual(first);
    await expect(
      fixture.service.record(fixture.actors.one, seeded.requestId, 'replay', {
        action: 'CANCEL',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(await counts(fixture.db, seeded.requestId)).toMatchObject({
      actions: 1,
      approval_audits: 1,
      approval_events: 1,
      subject_events: 1,
      keys: 1,
    });
  });

  it('serializes concurrent approvers and terminal decisions with one deterministic winner', async () => {
    const partial = await seedRequest(fixture, {
      steps: [{ roleId: checkerOneRoleId, minApprovals: 2 }],
    });
    const approvals = await Promise.allSettled([
      fixture.service.record(fixture.actors.one, partial.requestId, 'race-approve-1', {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
      fixture.service.record(fixture.actors.two, partial.requestId, 'race-approve-2', {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ]);
    expect(approvals.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(approvals.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect((await counts(fixture.db, partial.requestId)).actions).toBe(1);

    const terminal = await seedRequest(fixture);
    const decisions = await Promise.allSettled([
      fixture.service.record(fixture.actors.one, terminal.requestId, 'race-reject-1', {
        action: 'REJECT',
        comment: 'One',
        expectedVersion: 1,
      }),
      fixture.service.record(fixture.actors.two, terminal.requestId, 'race-reject-2', {
        action: 'REJECT',
        comment: 'Two',
        expectedVersion: 1,
      }),
    ]);
    expect(decisions.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const loser = decisions.find((result) => result.status === 'rejected');
    expect(loser).toMatchObject({ status: 'rejected', reason: { code: 'STATE_CONFLICT' } });
    expect((await counts(fixture.db, terminal.requestId)).actions).toBe(1);
  });

  it('materializes a due expiration atomically and never appends an action or mutates the subject', async () => {
    const seeded = await seedRequest(fixture, {
      expiresAt: new Date(Date.now() - 30_000).toISOString(),
    });
    await expect(
      fixture.service.record(fixture.actors.one, seeded.requestId, 'expired', {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const request = await sql<{ status: string; version_no: number }>`
      SELECT status,version_no FROM approval_requests WHERE id=${seeded.requestId}
    `.execute(fixture.db);
    expect(request.rows[0]).toEqual({ status: 'EXPIRED', version_no: 2 });
    expect(await subject(fixture.db, seeded.subjectId)).toEqual({ label: 'Before', version_no: 1 });
    expect((await counts(fixture.db, seeded.requestId)).actions).toBe(0);
    const evidence = await sql<{ audits: number; events: number }>`
      SELECT
        (SELECT count(*)::int FROM audit_logs WHERE entity_id=${seeded.requestId} AND action='approval.request.expired') AS audits,
        (SELECT count(*)::int FROM outbox_events WHERE aggregate_id=${seeded.requestId} AND event_type='approval.expired') AS events
    `.execute(fixture.db);
    expect(evidence.rows[0]).toEqual({ audits: 1, events: 1 });
  });

  it('rolls back final activation when outbox persistence fails', async () => {
    const seeded = await seedRequest(fixture);
    class FailingOutbox extends OutboxService {
      override append(): Promise<string> {
        return Promise.reject(new Error('Injected outbox failure'));
      }
    }
    const service = new ApprovalActionService(
      fixture.db,
      (() => {
        const registry = new ApprovalSubjectAdapterRegistry();
        registry.register(fixture.adapter);
        return registry;
      })(),
      new AccessPolicyService(fixture.db),
      new IdempotencyService(),
      new AuditService(),
      new FailingOutbox(),
    );
    await expect(
      service.record(fixture.actors.one, seeded.requestId, 'outbox-failure', {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).rejects.toThrow('Injected outbox failure');
    expect(await subject(fixture.db, seeded.subjectId)).toEqual({ label: 'Before', version_no: 1 });
    expect(await counts(fixture.db, seeded.requestId)).toEqual({
      actions: 0,
      approval_audits: 0,
      subject_audits: 0,
      approval_events: 0,
      subject_events: 0,
      keys: 0,
    });
  });
});
