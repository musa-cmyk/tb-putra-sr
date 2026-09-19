import { randomUUID } from 'node:crypto';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { createTestDatabase } from '@tbpsr/testing';
import { sql, type Transaction } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { AppError } from '../../src/common/contracts.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { ApprovalRequestService } from '../../src/modules/approvals/approval-request.service.js';
import type {
  ApprovalAdapterContext,
  ApprovalSubjectAdapter,
  ApprovalSubjectState,
} from '../../src/modules/approvals/approval-subject-adapter.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';

const companyId = '30000000-0000-4000-8000-000000000001';
const otherCompanyId = '30000000-0000-4000-8000-000000000002';
const userId = '30000000-0000-4000-8000-000000000003';
const sessionId = '30000000-0000-4000-8000-000000000004';
const makerRoleId = '30000000-0000-4000-8000-000000000005';
const approverRoleId = '30000000-0000-4000-8000-000000000006';
const secondApproverRoleId = '30000000-0000-4000-8000-000000000007';
const subjectType = 'test.subject';
const actionCode = 'test.subject.change';
const makerPermission = 'approval.request.read';

interface FakeSubject extends ApprovalSubjectState {
  data: { label: string };
}

function objectValue(value: JsonValue): { [key: string]: JsonValue } {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected a JSON object');
  }
  return value;
}

class FakeSubjectAdapter implements ApprovalSubjectAdapter {
  readonly subjectType = subjectType;
  readonly module = 'test';
  readonly supportedActionCodes = [actionCode, 'test.subject.other'] as const;
  readonly requiresSubjectVersion = true;
  readonly subjects = new Map<string, FakeSubject>();
  mutationCount = 0;
  allowRead = true;

  makerPermission(): string {
    return makerPermission;
  }

  supportsPayloadSchemaVersion(_actionCode: string, schemaVersion: number): boolean {
    return schemaVersion === 1;
  }

  readSubject(
    _transaction: Transaction<DatabaseSchema>,
    input: { actor: ActorContext; subjectId: string; actionCode: string },
  ): Promise<ApprovalSubjectState | null> {
    void input.actor;
    void input.actionCode;
    return Promise.resolve(this.subjects.get(input.subjectId) ?? null);
  }

  authorizeSubjectRead(_context: ApprovalAdapterContext): Promise<boolean> {
    void _context;
    return Promise.resolve(this.allowRead);
  }

  canonicalizeProposal(_context: ApprovalAdapterContext, proposal: unknown): Promise<JsonValue> {
    void _context;
    if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) {
      throw AppError.validation('proposal', 'OBJECT_REQUIRED', 'Proposal must be an object');
    }
    const record = proposal as Record<string, unknown>;
    return Promise.resolve({
      label: typeof record.label === 'string' ? record.label.trim().replaceAll(/\s+/g, ' ') : '',
      amount: typeof record.amount === 'number' ? record.amount : -1,
    });
  }

  validateProposal(
    _context: ApprovalAdapterContext,
    proposal: JsonValue,
    _schemaVersion: number,
  ): Promise<void> {
    void _context;
    void _schemaVersion;
    const record = objectValue(proposal);
    if (typeof record.label !== 'string' || record.label.length === 0) {
      throw AppError.validation('proposal.label', 'REQUIRED', 'Label is required');
    }
    if (typeof record.amount !== 'number' || record.amount < 0) {
      throw AppError.validation('proposal.amount', 'MINIMUM', 'Amount must not be negative');
    }
    return Promise.resolve();
  }

  matchesPolicyCondition(
    _context: ApprovalAdapterContext,
    proposal: JsonValue,
    condition: JsonValue,
  ): Promise<boolean> {
    const policy = objectValue(condition);
    if (policy.invalid === true) throw new Error('invalid test condition');
    if (typeof policy.minimum_amount === 'number') {
      const payload = objectValue(proposal);
      return Promise.resolve(
        typeof payload.amount === 'number' && payload.amount >= policy.minimum_amount,
      );
    }
    return Promise.resolve(true);
  }

  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    const subject = context.subject as FakeSubject;
    return Promise.resolve({ label: subject.data.label });
  }

  renderSafeProposedChange(
    _context: ApprovalAdapterContext,
    proposal: JsonValue,
  ): Promise<JsonValue> {
    return Promise.resolve(proposal);
  }

  acquireSubjectLock(_context: ApprovalAdapterContext): Promise<void> {
    void _context;
    return Promise.resolve();
  }

  activateApprovedProposal(): Promise<never> {
    return Promise.reject(new Error('Activation is outside approval-request creation tests'));
  }
}

interface Fixture {
  db: Database;
  close: () => Promise<void>;
  actor: ActorContext;
  adapter: FakeSubjectAdapter;
  registry: ApprovalSubjectAdapterRegistry;
  audit: AuditService;
  idempotency: IdempotencyService;
  outbox: OutboxService;
  service: ApprovalRequestService;
  subjectId: string;
}

async function seedPolicy(
  db: Database,
  input: {
    scopeId?: string | null;
    condition?: JsonValue;
    expiresAfterMinutes?: number | null;
    steps?: Array<{
      stepNo: number;
      roleId: string | null;
      minApprovals?: number;
      allowSelfApproval?: boolean;
      slaMinutes?: number | null;
    }>;
    action?: string;
  } = {},
): Promise<string> {
  const id = randomUUID();
  await sql`
    INSERT INTO approval_policies(
      id, company_id, module, action_code, scope_type, scope_id, condition_json,
      expires_after_minutes, effective_from, created_by
    ) VALUES (
      ${id}, ${companyId}, 'test', ${input.action ?? actionCode}, 'COMPANY',
      ${input.scopeId === undefined ? companyId : input.scopeId},
      ${JSON.stringify(input.condition ?? {})}::jsonb,
      ${input.expiresAfterMinutes ?? null}, now() - interval '1 minute', ${userId}
    )
  `.execute(db);
  for (const step of input.steps ?? [
    { stepNo: 1, roleId: approverRoleId, slaMinutes: 30 },
    { stepNo: 2, roleId: secondApproverRoleId, minApprovals: 2, slaMinutes: null },
  ]) {
    await sql`
      INSERT INTO approval_policy_steps(
        id, company_id, approval_policy_id, step_no, approver_role_id,
        min_approvals, allow_self_approval, sla_minutes, created_by
      ) VALUES (
        ${randomUUID()}, ${companyId}, ${id}, ${step.stepNo}, ${step.roleId},
        ${step.minApprovals ?? 1}, ${step.allowSelfApproval ?? false},
        ${step.slaMinutes ?? null}, ${userId}
      )
    `.execute(db);
  }
  return id;
}

async function createFixture(): Promise<Fixture> {
  const { database: db, close } = await createTestDatabase();
  const actor: ActorContext = {
    userId,
    companyId,
    sessionId,
    securityEpoch: 1,
    requestId: randomUUID(),
  };
  await sql`
    INSERT INTO companies(id, code, name)
    VALUES (${companyId}, 'APR', 'Approval Tenant'),
           (${otherCompanyId}, 'APR2', 'Other Tenant')
  `.execute(db);
  await sql`
    INSERT INTO users(id, company_id, username, account_status, active, created_by)
    VALUES (${userId}, ${companyId}, 'maker', 'ACTIVE', true, ${userId})
  `.execute(db);
  await sql`
    INSERT INTO user_sessions(
      id, company_id, user_id, status, client_type, auth_time, last_seen_at,
      idle_expires_at, absolute_expires_at, csrf_token_hash, created_by
    ) VALUES (
      ${sessionId}, ${companyId}, ${userId}, 'ACTIVE', 'OPERATIONS_WEB', now(), now(),
      now() + interval '1 hour', now() + interval '1 day', ${'0'.repeat(64)}, ${userId}
    )
  `.execute(db);
  await sql`
    INSERT INTO roles(id, company_id, code, name, created_by)
    VALUES (${makerRoleId}, ${companyId}, 'MAKER_TEST', 'Maker test', ${userId}),
           (${approverRoleId}, ${companyId}, 'APPROVER_TEST', 'Approver test', ${userId}),
           (${secondApproverRoleId}, ${companyId}, 'APPROVER_TEST_2', 'Approver test 2', ${userId})
  `.execute(db);
  await sql`
    INSERT INTO user_roles(company_id, user_id, role_id, effective_from, created_by)
    VALUES (${companyId}, ${userId}, ${makerRoleId}, now() - interval '1 minute', ${userId})
  `.execute(db);
  await sql`
    INSERT INTO role_permissions(company_id, role_id, permission_id, effect, created_by)
    SELECT ${companyId}, ${makerRoleId}, id, 'ALLOW', ${userId}
    FROM permissions WHERE code = ${makerPermission}
  `.execute(db);
  await sql`
    INSERT INTO user_scopes(company_id, user_id, scope_type, scope_id, effect, created_by)
    VALUES (${companyId}, ${userId}, 'COMPANY', ${companyId}, 'ALLOW', ${userId})
  `.execute(db);

  const adapter = new FakeSubjectAdapter();
  const subjectId = randomUUID();
  adapter.subjects.set(subjectId, {
    companyId,
    versionNo: 7,
    scope: { scopeType: 'COMPANY', scopeId: companyId },
    data: { label: 'Subject one' },
  });
  const registry = new ApprovalSubjectAdapterRegistry();
  registry.register(adapter);
  const audit = new AuditService();
  const idempotency = new IdempotencyService();
  const outbox = new OutboxService();
  const service = new ApprovalRequestService(
    db,
    registry,
    new AccessPolicyService(db),
    idempotency,
    audit,
    outbox,
  );
  return { db, close, actor, adapter, registry, audit, idempotency, outbox, service, subjectId };
}

function command(fixture: Fixture, overrides: Record<string, unknown> = {}) {
  return {
    subjectType,
    subjectId: fixture.subjectId,
    actionCode,
    proposedPayload: { label: '  Changed   label ', amount: 25 },
    payloadSchemaVersion: 1,
    expectedSubjectVersion: 7,
    ...overrides,
  };
}

describe('F0-B.2 approval request creation service', () => {
  let fixture: Fixture;

  beforeEach(async () => {
    fixture = await createFixture();
  }, 60_000);

  afterEach(async () => {
    await fixture.close();
  });

  it('creates a PENDING request with an exact immutable policy/step snapshot and no subject mutation', async () => {
    const policyId = await seedPolicy(fixture.db, { expiresAfterMinutes: 120 });
    const result = await fixture.service.create(fixture.actor, 'create-success', command(fixture));
    expect(result).toMatchObject({
      status: 'PENDING',
      version_no: 1,
      approval_policy_id: policyId,
      approval_policy_version_no: 1,
      subject_version_no: 7,
      current_step_no: 1,
      current_approver_role_id: approverRoleId,
      correlation_id: fixture.actor.requestId,
    });
    expect(new Date(result.expires_at!).getTime() - new Date(result.requested_at).getTime()).toBe(
      120 * 60_000,
    );
    expect(
      new Date(result.sla_due_at!).getTime() - new Date(result.step_started_at).getTime(),
    ).toBe(30 * 60_000);

    const stored = await sql<{
      policy_snapshot_json: JsonValue;
      proposed_payload_json: JsonValue;
      payload_hash: string;
    }>`
      SELECT policy_snapshot_json, proposed_payload_json, payload_hash
      FROM approval_requests WHERE id = ${result.id}
    `.execute(fixture.db);
    const snapshot = objectValue(stored.rows[0]!.policy_snapshot_json);
    expect(snapshot).toMatchObject({
      approval_policy_id: policyId,
      approval_policy_version_no: 1,
      module: 'test',
      action_code: actionCode,
      scope_type: 'COMPANY',
      scope_id: companyId,
      matched_conditions: {},
      expires_after_minutes: 120,
      steps: [
        {
          step_no: 1,
          approver_role_id: approverRoleId,
          min_approvals: 1,
          allow_self_approval: false,
          sla_minutes: 30,
        },
        {
          step_no: 2,
          approver_role_id: secondApproverRoleId,
          min_approvals: 2,
          allow_self_approval: false,
          sla_minutes: null,
        },
      ],
    });
    expect(stored.rows[0]!.proposed_payload_json).toEqual({ label: 'Changed label', amount: 25 });
    expect(stored.rows[0]!.payload_hash).toBe(
      fixture.idempotency.requestHash({ label: 'Changed label', amount: 25 }),
    );
    expect(fixture.adapter.mutationCount).toBe(0);

    const evidence = await sql<{
      audits: number;
      events: number;
      keys: number;
      audit_after: JsonValue;
      event_payload: JsonValue;
    }>`
      SELECT
        (SELECT count(*)::int FROM audit_logs WHERE action = 'approval.requested') AS audits,
        (SELECT count(*)::int FROM outbox_events WHERE event_type = 'approval.requested') AS events,
        (SELECT count(*)::int FROM idempotency_keys WHERE resource_id = ${result.id}) AS keys,
        (SELECT after_json FROM audit_logs WHERE action = 'approval.requested') AS audit_after,
        (SELECT payload_json FROM outbox_events WHERE event_type = 'approval.requested') AS event_payload
    `.execute(fixture.db);
    expect(evidence.rows[0]).toMatchObject({ audits: 1, events: 1, keys: 1 });
    expect(JSON.stringify(evidence.rows[0]!.audit_after)).not.toContain('Changed label');
    expect(JSON.stringify(evidence.rows[0]!.event_payload)).not.toContain('Changed label');
  });

  it('freezes snapshots when the policy changes after request creation', async () => {
    const policyId = await seedPolicy(fixture.db, { expiresAfterMinutes: 60 });
    const created = await fixture.service.create(fixture.actor, 'snapshot-drift', command(fixture));
    await sql`
      UPDATE approval_policies
      SET condition_json = '{"minimum_amount":100}'::jsonb,
          expires_after_minutes = 10,
          version_no = version_no + 1,
          updated_at = now(),
          updated_by = ${userId}
      WHERE id = ${policyId}
    `.execute(fixture.db);
    await sql`
      UPDATE approval_policy_steps
      SET sla_minutes = 5, version_no = version_no + 1, updated_at = now(), updated_by = ${userId}
      WHERE approval_policy_id = ${policyId} AND step_no = 1
    `.execute(fixture.db);
    const stored = await sql<{
      policy_snapshot_json: JsonValue;
      expires_at: Date;
      sla_due_at: Date;
    }>`
      SELECT policy_snapshot_json, expires_at, sla_due_at FROM approval_requests WHERE id = ${created.id}
    `.execute(fixture.db);
    const snapshot = objectValue(stored.rows[0]!.policy_snapshot_json);
    expect(snapshot.approval_policy_version_no).toBe(1);
    expect(snapshot.expires_after_minutes).toBe(60);
    expect(snapshot.matched_conditions).toEqual({});
    expect(snapshot.steps).toEqual(
      expect.arrayContaining([expect.objectContaining({ step_no: 1, sla_minutes: 30 })]),
    );
    expect(await fixture.service.create(fixture.actor, 'snapshot-drift', command(fixture))).toEqual(
      created,
    );
  });

  it('replays the same request and rejects the same key with a different canonical body', async () => {
    await seedPolicy(fixture.db);
    const first = await fixture.service.create(
      fixture.actor,
      'idempotent-create',
      command(fixture),
    );
    const replay = await fixture.service.create(
      fixture.actor,
      'idempotent-create',
      command(fixture, { proposedPayload: { label: 'Changed label', amount: 25 } }),
    );
    expect(replay).toEqual(first);
    await expect(
      fixture.service.create(
        fixture.actor,
        'idempotent-create',
        command(fixture, { proposedPayload: { label: 'Different', amount: 26 } }),
      ),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    const counts = await sql<{ requests: number; audits: number; events: number }>`
      SELECT
        (SELECT count(*)::int FROM approval_requests) AS requests,
        (SELECT count(*)::int FROM audit_logs WHERE action='approval.requested') AS audits,
        (SELECT count(*)::int FROM outbox_events WHERE event_type='approval.requested') AS events
    `.execute(fixture.db);
    expect(counts.rows[0]).toEqual({ requests: 1, audits: 1, events: 1 });
  });

  it('fails closed for missing, ambiguous, malformed, or unavailable-role policies', async () => {
    await expect(
      fixture.service.create(fixture.actor, 'missing-policy', command(fixture)),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });

    await seedPolicy(fixture.db, {
      action: 'test.subject.other',
      condition: { minimum_amount: 100 },
    });
    await expect(
      fixture.service.create(
        fixture.actor,
        'condition-no-match',
        command(fixture, { actionCode: 'test.subject.other' }),
      ),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });

    await seedPolicy(fixture.db, { scopeId: null });
    await seedPolicy(fixture.db, { scopeId: companyId });
    await expect(
      fixture.service.create(fixture.actor, 'ambiguous-policy', command(fixture)),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });

    await fixture.close();
    fixture = await createFixture();
    await seedPolicy(fixture.db, { condition: { invalid: true } });
    await expect(
      fixture.service.create(fixture.actor, 'invalid-policy', command(fixture)),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });

    await fixture.close();
    fixture = await createFixture();
    await seedPolicy(fixture.db, { steps: [{ stepNo: 1, roleId: approverRoleId }] });
    await sql`UPDATE roles SET active=false, version_no=version_no+1 WHERE id=${approverRoleId}`.execute(
      fixture.db,
    );
    await expect(
      fixture.service.create(fixture.actor, 'missing-role', command(fixture)),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  }, 60_000);

  it('fails closed for unknown adapters, invalid proposals, unsupported schemas, and stale versions', async () => {
    await seedPolicy(fixture.db);
    await expect(
      fixture.service.create(
        fixture.actor,
        'unknown-adapter',
        command(fixture, { subjectType: 'unknown.subject' }),
      ),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await expect(
      fixture.service.create(
        fixture.actor,
        'invalid-proposal',
        command(fixture, { proposedPayload: { label: '', amount: -1 } }),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      fixture.service.create(
        fixture.actor,
        'unsupported-schema',
        command(fixture, { payloadSchemaVersion: 2 }),
      ),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await expect(
      fixture.service.create(
        fixture.actor,
        'stale-subject',
        command(fixture, { expectedSubjectVersion: 6 }),
      ),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await expect(
      fixture.service.create(
        fixture.actor,
        'missing-subject-version',
        command(fixture, { expectedSubjectVersion: undefined }),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('denies cross-company subjects, hidden subjects, and explicit permission DENY', async () => {
    await seedPolicy(fixture.db);
    const crossCompanySubject = randomUUID();
    fixture.adapter.subjects.set(crossCompanySubject, {
      companyId: otherCompanyId,
      versionNo: 1,
      scope: { scopeType: 'COMPANY', scopeId: otherCompanyId },
      data: { label: 'Other tenant subject' },
    });
    await expect(
      fixture.service.create(
        fixture.actor,
        'cross-company',
        command(fixture, { subjectId: crossCompanySubject, expectedSubjectVersion: 1 }),
      ),
    ).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });

    const mismatchedScopeSubject = randomUUID();
    fixture.adapter.subjects.set(mismatchedScopeSubject, {
      companyId,
      versionNo: 1,
      scope: { scopeType: 'COMPANY', scopeId: otherCompanyId },
      data: { label: 'Mismatched scope subject' },
    });
    await expect(
      fixture.service.create(
        fixture.actor,
        'cross-company-scope',
        command(fixture, { subjectId: mismatchedScopeSubject, expectedSubjectVersion: 1 }),
      ),
    ).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });

    fixture.adapter.allowRead = false;
    await expect(
      fixture.service.create(fixture.actor, 'hidden-subject', command(fixture)),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    fixture.adapter.allowRead = true;

    await sql`
      INSERT INTO user_scopes(company_id, user_id, scope_type, scope_id, effect, created_by)
      VALUES (${companyId}, ${userId}, 'COMPANY', ${companyId}, 'DENY', ${userId})
    `.execute(fixture.db);
    await expect(
      fixture.service.create(fixture.actor, 'scope-deny', command(fixture)),
    ).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
    await sql`
      DELETE FROM user_scopes
      WHERE company_id=${companyId} AND user_id=${userId} AND effect='DENY'
    `.execute(fixture.db);

    const denyRoleId = randomUUID();
    await sql`
      INSERT INTO roles(id, company_id, code, name, created_by)
      VALUES (${denyRoleId}, ${companyId}, 'DENY_TEST', 'Deny test', ${userId})
    `.execute(fixture.db);
    await sql`
      INSERT INTO user_roles(company_id, user_id, role_id, effective_from, created_by)
      VALUES (${companyId}, ${userId}, ${denyRoleId}, now() - interval '1 minute', ${userId})
    `.execute(fixture.db);
    await sql`
      INSERT INTO role_permissions(company_id, role_id, permission_id, effect, created_by)
      SELECT ${companyId}, ${denyRoleId}, id, 'DENY', ${userId}
      FROM permissions WHERE code = ${makerPermission}
    `.execute(fixture.db);
    await expect(
      fixture.service.create(fixture.actor, 'deny-wins', command(fixture)),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('rejects duplicate open requests and protects immutable proposal/hash fields', async () => {
    await seedPolicy(fixture.db);
    const created = await fixture.service.create(fixture.actor, 'first-open', command(fixture));
    await expect(
      fixture.service.create(fixture.actor, 'second-open', command(fixture)),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await expect(
      sql`
        UPDATE approval_requests
        SET proposed_payload_json = '{"label":"tampered","amount":1}'::jsonb,
            payload_hash = ${'f'.repeat(64)},
            version_no = version_no + 1,
            updated_at = now(),
            updated_by = ${userId}
        WHERE id = ${created.id}
      `.execute(fixture.db),
    ).rejects.toThrow(/immutable/i);
  });

  it('links a same-company returned predecessor without reopening or mutating it', async () => {
    await seedPolicy(fixture.db);
    const predecessor = await fixture.service.create(
      fixture.actor,
      'predecessor',
      command(fixture),
    );
    await sql`
      UPDATE approval_requests
      SET status='RETURNED', current_approver_role_id=NULL, decision_at=now(),
          version_no=version_no+1, updated_at=now(), updated_by=${userId}
      WHERE id=${predecessor.id}
    `.execute(fixture.db);
    const replacement = await fixture.service.create(
      { ...fixture.actor, requestId: randomUUID() },
      'replacement',
      command(fixture, { supersedesApprovalRequestId: predecessor.id }),
    );
    expect(replacement.supersedes_approval_request_id).toBe(predecessor.id);
    const prior = await sql<{ status: string; version_no: number }>`
      SELECT status, version_no FROM approval_requests WHERE id=${predecessor.id}
    `.execute(fixture.db);
    expect(prior.rows[0]).toEqual({ status: 'RETURNED', version_no: 2 });
    expect(fixture.adapter.mutationCount).toBe(0);
  });

  it.each(['audit', 'outbox', 'idempotency'] as const)(
    'rolls back request, audit, outbox, and idempotency when %s completion fails',
    async (failure) => {
      await seedPolicy(fixture.db);
      if (failure === 'audit') {
        vi.spyOn(fixture.audit, 'append').mockRejectedValueOnce(
          new Error('injected audit failure'),
        );
      } else if (failure === 'outbox') {
        vi.spyOn(fixture.outbox, 'append').mockRejectedValueOnce(
          new Error('injected outbox failure'),
        );
      } else {
        vi.spyOn(fixture.idempotency, 'complete').mockRejectedValueOnce(
          new Error('injected idempotency failure'),
        );
      }
      await expect(
        fixture.service.create(fixture.actor, `rollback-${failure}`, command(fixture)),
      ).rejects.toThrow(`injected ${failure} failure`);
      const counts = await sql<{
        requests: number;
        audits: number;
        events: number;
        keys: number;
      }>`
        SELECT
          (SELECT count(*)::int FROM approval_requests) AS requests,
          (SELECT count(*)::int FROM audit_logs) AS audits,
          (SELECT count(*)::int FROM outbox_events) AS events,
          (SELECT count(*)::int FROM idempotency_keys) AS keys
      `.execute(fixture.db);
      expect(counts.rows[0]).toEqual({ requests: 0, audits: 0, events: 0, keys: 0 });
      expect(fixture.adapter.mutationCount).toBe(0);
    },
  );
});
