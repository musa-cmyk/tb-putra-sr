import { randomUUID } from 'node:crypto';
import type { FastifyReply } from 'fastify';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { createTestDatabase } from '@tbpsr/testing';
import { sql, type Transaction } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActorContext, AuthenticatedRequest } from '../../src/common/contracts.js';
import { ApprovalReadController } from '../../src/modules/approvals/approval-read.controller.js';
import type { ApprovalListQuery } from '../../src/modules/approvals/approval-read.service.js';
import { ApprovalReadService } from '../../src/modules/approvals/approval-read.service.js';
import type {
  ApprovalAdapterContext,
  ApprovalSubjectAdapter,
  ApprovalSubjectState,
} from '../../src/modules/approvals/approval-subject-adapter.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';

const companyId = '40000000-0000-4000-8000-000000000001';
const otherCompanyId = '40000000-0000-4000-8000-000000000002';
const viewerId = '40000000-0000-4000-8000-000000000003';
const makerId = '40000000-0000-4000-8000-000000000004';
const wrongRoleUserId = '40000000-0000-4000-8000-000000000005';
const noPermissionUserId = '40000000-0000-4000-8000-000000000006';
const otherViewerId = '40000000-0000-4000-8000-000000000007';
const viewerRoleId = '40000000-0000-4000-8000-000000000008';
const approverRoleId = '40000000-0000-4000-8000-000000000009';
const wrongRoleId = '40000000-0000-4000-8000-000000000010';
const otherViewerRoleId = '40000000-0000-4000-8000-000000000011';
const policyId = '40000000-0000-4000-8000-000000000012';
const branchId = '40000000-0000-4000-8000-000000000013';
const subjectType = 'read.subject';
const actionCode = 'read.subject.change';

interface FakeSubject extends ApprovalSubjectState {
  data: { label: string; internalSecret: string };
}

class ReadSubjectAdapter implements ApprovalSubjectAdapter {
  readonly subjectType = subjectType;
  readonly module = 'read';
  readonly supportedActionCodes = [actionCode] as const;
  readonly requiresSubjectVersion = true;
  readonly subjects = new Map<string, FakeSubject>();
  readonly deniedSubjects = new Set<string>();

  makerPermission(): string {
    return 'approval.request.read';
  }

  supportsPayloadSchemaVersion(_actionCode: string, version: number): boolean {
    return version === 1;
  }

  readSubject(
    _transaction: Transaction<DatabaseSchema>,
    input: { actor: ActorContext; subjectId: string; actionCode: string },
  ): Promise<ApprovalSubjectState | null> {
    void _transaction;
    void input.actor;
    void input.actionCode;
    return Promise.resolve(this.subjects.get(input.subjectId) ?? null);
  }

  authorizeSubjectRead(context: ApprovalAdapterContext): Promise<boolean> {
    return Promise.resolve(!this.deniedSubjects.has(context.subjectId));
  }

  canonicalizeProposal(_context: ApprovalAdapterContext, proposal: unknown): Promise<JsonValue> {
    void _context;
    return Promise.resolve(proposal as JsonValue);
  }

  validateProposal(
    _context: ApprovalAdapterContext,
    _proposal: JsonValue,
    _schemaVersion: number,
  ): Promise<void> {
    void _context;
    void _proposal;
    void _schemaVersion;
    return Promise.resolve();
  }

  matchesPolicyCondition(
    _context: ApprovalAdapterContext,
    _proposal: JsonValue,
    _condition: JsonValue,
  ): Promise<boolean> {
    void _context;
    void _proposal;
    void _condition;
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
    void _context;
    const record =
      proposal && typeof proposal === 'object' && !Array.isArray(proposal) ? proposal : {};
    return Promise.resolve({ label: record.label ?? null });
  }

  acquireSubjectLock(_context: ApprovalAdapterContext): Promise<void> {
    void _context;
    return Promise.resolve();
  }

  activateApprovedProposal(): Promise<never> {
    return Promise.reject(new Error('Activation is outside approval-read tests'));
  }
}

interface Fixture {
  db: Database;
  close: () => Promise<void>;
  adapter: ReadSubjectAdapter;
  registry: ApprovalSubjectAdapterRegistry;
  service: ApprovalReadService;
  controller: ApprovalReadController;
  actor: ActorContext;
  wrongRoleActor: ActorContext;
  noPermissionActor: ActorContext;
  otherActor: ActorContext;
}

function actor(userId: string, tenantId = companyId): ActorContext {
  return {
    userId,
    companyId: tenantId,
    sessionId: randomUUID(),
    securityEpoch: 1,
    requestId: randomUUID(),
  };
}

function listQuery(overrides: Partial<ApprovalListQuery> = {}): ApprovalListQuery {
  return {
    visibility: 'ALL_VISIBLE',
    statuses: [],
    pageSize: 25,
    sort: '-requested_at',
    ...overrides,
  };
}

function jsonString(value: JsonValue | undefined, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} was not a string`);
  return value;
}

function policySnapshot(scopeId = companyId): JsonValue {
  return {
    approval_policy_id: policyId,
    approval_policy_version_no: 3,
    module: 'read',
    action_code: actionCode,
    scope_type: scopeId === companyId ? 'COMPANY' : 'BRANCH',
    scope_id: scopeId,
    matched_conditions: { threshold_code: 'SAFE_THRESHOLD' },
    effective_from: '2026-09-01T00:00:00.000Z',
    effective_to: null,
    expires_after_minutes: 120,
    steps: [
      {
        step_no: 1,
        approver_role_id: approverRoleId,
        min_approvals: 2,
        allow_self_approval: false,
        sla_minutes: 30,
      },
    ],
  };
}

async function seedRequest(
  fixture: Fixture,
  input: {
    id?: string;
    subjectId?: string;
    subjectType?: string;
    requestedBy?: string;
    requestedAt?: string;
    status?:
      'PENDING' | 'IN_REVIEW' | 'APPROVED' | 'REJECTED' | 'RETURNED' | 'CANCELLED' | 'EXPIRED';
    versionNo?: number;
    scopeType?: 'COMPANY' | 'BRANCH';
    scopeId?: string;
    slaDueAt?: string | null;
    expiresAt?: string | null;
    addSubject?: boolean;
  } = {},
): Promise<{ id: string; subjectId: string }> {
  const id = input.id ?? randomUUID();
  const subjectId = input.subjectId ?? randomUUID();
  const status = input.status ?? 'PENDING';
  const open = status === 'PENDING' || status === 'IN_REVIEW';
  const requestedAt = input.requestedAt ?? '2026-09-14T08:00:00.000Z';
  const scopeType = input.scopeType ?? 'COMPANY';
  const scopeId = input.scopeId ?? companyId;
  if (input.addSubject !== false && input.subjectType !== 'unknown.subject') {
    fixture.adapter.subjects.set(subjectId, {
      companyId,
      versionNo: 4,
      scope:
        scopeType === 'BRANCH'
          ? { scopeType: 'BRANCH', scopeId, branchId: scopeId }
          : { scopeType: 'COMPANY', scopeId: companyId },
      data: { label: `Safe ${subjectId.slice(0, 8)}`, internalSecret: 'subject-secret' },
    });
  }
  await sql`
    INSERT INTO approval_requests(
      id, company_id, document_no, status, version_no, created_by, updated_by,
      approval_policy_id, approval_policy_version_no, policy_snapshot_json,
      subject_type, subject_id, subject_version_no, action_code, scope_type, scope_id,
      proposed_payload_json, payload_schema_version, payload_hash,
      requested_by, requested_at, current_step_no, current_approver_role_id,
      step_started_at, sla_due_at, expires_at, decision_at, correlation_id
    ) VALUES (
      ${id}, ${companyId}, ${`APR-${id}`}, ${status}, ${input.versionNo ?? 1},
      ${input.requestedBy ?? makerId}, ${input.requestedBy ?? makerId},
      ${policyId}, 3, ${JSON.stringify(policySnapshot(scopeId))}::jsonb,
      ${input.subjectType ?? subjectType}, ${subjectId}, 4, ${actionCode}, ${scopeType}, ${scopeId},
      ${JSON.stringify({ label: 'Safe proposed change', raw_secret: 'top-secret-proposal' })}::jsonb,
      1, ${'a'.repeat(64)}, ${input.requestedBy ?? makerId}, ${requestedAt}, 1,
      ${open ? approverRoleId : null}, ${requestedAt}, ${input.slaDueAt ?? null},
      ${input.expiresAt ?? null}, ${open ? null : requestedAt}, ${randomUUID()}
    )
  `.execute(fixture.db);
  return { id, subjectId };
}

async function createFixture(): Promise<Fixture> {
  const { database: db, close } = await createTestDatabase();
  await sql`
    INSERT INTO companies(id, code, name)
    VALUES (${companyId}, 'READ', 'Approval Read Tenant'),
           (${otherCompanyId}, 'READ2', 'Other Read Tenant')
  `.execute(db);
  await sql`
    INSERT INTO users(id, company_id, username, account_status, active, created_by)
    VALUES (${viewerId}, ${companyId}, 'viewer', 'ACTIVE', true, ${viewerId}),
           (${makerId}, ${companyId}, 'maker', 'ACTIVE', true, ${viewerId}),
           (${wrongRoleUserId}, ${companyId}, 'wrong-role', 'ACTIVE', true, ${viewerId}),
           (${noPermissionUserId}, ${companyId}, 'no-permission', 'ACTIVE', true, ${viewerId}),
           (${otherViewerId}, ${otherCompanyId}, 'other-viewer', 'ACTIVE', true, ${otherViewerId})
  `.execute(db);
  await sql`
    INSERT INTO branches(id, company_id, code, name, address_json, created_by)
    VALUES (${branchId}, ${companyId}, 'B-READ', 'Read Branch', '{}'::jsonb, ${viewerId})
  `.execute(db);
  await sql`
    INSERT INTO roles(id, company_id, code, name, created_by)
    VALUES (${viewerRoleId}, ${companyId}, 'APPROVAL_READER', 'Approval reader', ${viewerId}),
           (${approverRoleId}, ${companyId}, 'APPROVAL_CHECKER', 'Approval checker', ${viewerId}),
           (${wrongRoleId}, ${companyId}, 'WRONG_CHECKER', 'Wrong checker', ${viewerId}),
           (${otherViewerRoleId}, ${otherCompanyId}, 'OTHER_READER', 'Other reader', ${otherViewerId})
  `.execute(db);
  await sql`
    INSERT INTO user_roles(company_id, user_id, role_id, effective_from, created_by)
    VALUES (${companyId}, ${viewerId}, ${viewerRoleId}, now()-interval '1 minute', ${viewerId}),
           (${companyId}, ${viewerId}, ${approverRoleId}, now()-interval '1 minute', ${viewerId}),
           (${companyId}, ${wrongRoleUserId}, ${wrongRoleId}, now()-interval '1 minute', ${viewerId}),
           (${otherCompanyId}, ${otherViewerId}, ${otherViewerRoleId}, now()-interval '1 minute', ${otherViewerId})
  `.execute(db);
  await sql`
    INSERT INTO role_permissions(company_id, role_id, permission_id, effect, created_by)
    SELECT ${companyId}, ${viewerRoleId}, id, 'ALLOW', ${viewerId}
    FROM permissions WHERE code IN ('approval.request.read', 'approval.action.create')
  `.execute(db);
  await sql`
    INSERT INTO role_permissions(company_id, role_id, permission_id, effect, created_by)
    SELECT ${companyId}, ${wrongRoleId}, id, 'ALLOW', ${viewerId}
    FROM permissions WHERE code='approval.request.read'
  `.execute(db);
  await sql`
    INSERT INTO role_permissions(company_id, role_id, permission_id, effect, created_by)
    SELECT ${otherCompanyId}, ${otherViewerRoleId}, id, 'ALLOW', ${otherViewerId}
    FROM permissions WHERE code='approval.request.read'
  `.execute(db);
  await sql`
    INSERT INTO user_scopes(company_id, user_id, scope_type, scope_id, effect, created_by)
    VALUES (${companyId}, ${viewerId}, 'COMPANY', ${companyId}, 'ALLOW', ${viewerId}),
           (${companyId}, ${wrongRoleUserId}, 'COMPANY', ${companyId}, 'ALLOW', ${viewerId}),
           (${companyId}, ${noPermissionUserId}, 'COMPANY', ${companyId}, 'ALLOW', ${viewerId}),
           (${otherCompanyId}, ${otherViewerId}, 'COMPANY', ${otherCompanyId}, 'ALLOW', ${otherViewerId})
  `.execute(db);
  await sql`
    INSERT INTO approval_policies(
      id, company_id, module, action_code, scope_type, scope_id, condition_json,
      expires_after_minutes, effective_from, created_by, version_no
    ) VALUES (
      ${policyId}, ${companyId}, 'read', ${actionCode}, 'COMPANY', ${companyId},
      '{}'::jsonb, 120, now()-interval '1 day', ${viewerId}, 3
    )
  `.execute(db);
  await sql`
    INSERT INTO approval_policy_steps(
      id, company_id, approval_policy_id, step_no, approver_role_id,
      min_approvals, allow_self_approval, sla_minutes, created_by
    ) VALUES (
      ${randomUUID()}, ${companyId}, ${policyId}, 1, ${approverRoleId}, 2, false, 30, ${viewerId}
    )
  `.execute(db);

  const adapter = new ReadSubjectAdapter();
  const registry = new ApprovalSubjectAdapterRegistry();
  registry.register(adapter);
  const service = new ApprovalReadService(db, registry, new AccessPolicyService(db));
  return {
    db,
    close,
    adapter,
    registry,
    service,
    controller: new ApprovalReadController(service),
    actor: actor(viewerId),
    wrongRoleActor: actor(wrongRoleUserId),
    noPermissionActor: actor(noPermissionUserId),
    otherActor: actor(otherViewerId, otherCompanyId),
  };
}

describe('F0-B.3 approval read APIs', () => {
  let fixture: Fixture;

  beforeEach(async () => {
    fixture = await createFixture();
  }, 60_000);

  afterEach(async () => {
    await fixture.close();
  });

  it('returns only currently assigned requests with redacted adapter summaries', async () => {
    const assigned = await seedRequest(fixture);
    await seedRequest(fixture, { status: 'APPROVED' });
    const result = await fixture.service.list(fixture.actor, listQuery({ visibility: 'ASSIGNED' }));
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      id: assigned.id,
      current_approver_role_id: approverRoleId,
      permitted_actions: ['APPROVE', 'REJECT', 'RETURN', 'CANCEL'],
    });
    const summary = result.items[0]?.subject_summary;
    if (!summary || typeof summary !== 'object' || Array.isArray(summary)) {
      throw new Error('Subject summary was not an object');
    }
    expect(jsonString(summary.label, 'subject summary label')).toContain('Safe');
    expect(JSON.stringify(result)).not.toContain('subject-secret');
    expect(JSON.stringify(result)).not.toContain('top-secret-proposal');
  });

  it('supports requested-by-me and all-visible without bypassing role semantics', async () => {
    const mine = await seedRequest(fixture, { requestedBy: viewerId, status: 'APPROVED' });
    const visible = await seedRequest(fixture, { status: 'REJECTED' });
    const requested = await fixture.service.list(
      fixture.actor,
      listQuery({ visibility: 'REQUESTED_BY_ME' }),
    );
    expect(requested.items.map((item) => item.id)).toEqual([mine.id]);
    const all = await fixture.service.list(fixture.actor, listQuery());
    expect(new Set(all.items.map((item) => item.id))).toEqual(new Set([mine.id, visible.id]));
    const wrongRole = await fixture.service.list(
      fixture.wrongRoleActor,
      listQuery({ visibility: 'ASSIGNED' }),
    );
    expect(wrongRole.items).toEqual([]);
  });

  it('fails missing permission and explicit permission DENY closed', async () => {
    await seedRequest(fixture);
    await expect(
      fixture.service.list(fixture.noPermissionActor, listQuery()),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const denyRoleId = randomUUID();
    await sql`
      INSERT INTO roles(id, company_id, code, name, created_by)
      VALUES (${denyRoleId}, ${companyId}, 'READ_DENY', 'Read deny', ${viewerId})
    `.execute(fixture.db);
    await sql`
      INSERT INTO user_roles(company_id, user_id, role_id, effective_from, created_by)
      VALUES (${companyId}, ${viewerId}, ${denyRoleId}, now()-interval '1 minute', ${viewerId})
    `.execute(fixture.db);
    await sql`
      INSERT INTO role_permissions(company_id, role_id, permission_id, effect, created_by)
      SELECT ${companyId}, ${denyRoleId}, id, 'DENY', ${viewerId}
      FROM permissions WHERE code='approval.request.read'
    `.execute(fixture.db);
    await expect(fixture.service.list(fixture.actor, listQuery())).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('isolates companies and removes scope-denied records without cursor leakage', async () => {
    const branchRequest = await seedRequest(fixture, {
      scopeType: 'BRANCH',
      scopeId: branchId,
      status: 'APPROVED',
    });
    expect((await fixture.service.list(fixture.otherActor, listQuery())).items).toEqual([]);
    await sql`
      INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES (${companyId},${viewerId},'BRANCH',${branchId},'DENY',${viewerId})
    `.execute(fixture.db);
    const denied = await fixture.service.list(fixture.actor, listQuery({ pageSize: 1 }));
    expect(denied.items.find((item) => item.id === branchRequest.id)).toBeUndefined();
    expect(denied.nextCursor).toBeNull();
  });

  it('paginates stably and applies status, subject, action, requester, date, and sort filters', async () => {
    const ids: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const seeded = await seedRequest(fixture, {
        status: index === 0 ? 'REJECTED' : 'APPROVED',
        requestedAt: `2026-09-14T08:0${index}:00.000Z`,
      });
      ids.push(seeded.id);
    }
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await fixture.service.list(
        fixture.actor,
        listQuery({ pageSize: 2, ...(cursor ? { cursor } : {}) }),
      );
      seen.push(...page.items.map((item) => jsonString(item.id, 'approval ID')));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);

    const filtered = await fixture.service.list(
      fixture.actor,
      listQuery({
        statuses: ['REJECTED'],
        subjectType,
        actionCode,
        requestedBy: makerId,
        requestedAtGte: '2026-09-14T08:00:00.000Z',
        requestedAtLte: '2026-09-14T08:00:00.000Z',
        sort: 'requested_at',
      }),
    );
    expect(filtered.items.map((item) => item.id)).toEqual([ids[0]]);
  });

  it('returns authorized detail with safe snapshot, step progress, history, and proposed change', async () => {
    const request = await seedRequest(fixture, { status: 'IN_REVIEW', versionNo: 2 });
    await sql`
      INSERT INTO approval_actions(
        id, company_id, occurred_at, approval_request_id, step_no, actor_id,
        actor_role_id, action, comment, scope_type, scope_id,
        request_version_before, request_version_after, correlation_id
      ) VALUES (
        ${randomUUID()}, ${companyId}, now(), ${request.id}, 1, ${viewerId},
        ${approverRoleId}, 'APPROVE', NULL, 'COMPANY', ${companyId}, 1, 2, ${randomUUID()}
      )
    `.execute(fixture.db);
    const detail = await fixture.service.detail(fixture.actor, request.id);
    expect(detail.versionNo).toBe(2);
    expect(detail.data).toMatchObject({
      id: request.id,
      effective_status: 'IN_REVIEW',
      approval_policy: {
        id: policyId,
        version_no: 3,
        matched_conditions: { threshold_code: 'SAFE_THRESHOLD' },
      },
      steps: [
        expect.objectContaining({
          step_no: 1,
          min_approvals: 2,
          approval_count: 1,
          is_complete: false,
          is_current: true,
        }),
      ],
      proposed_change: { label: 'Safe proposed change' },
      action_history: [
        expect.objectContaining({
          action: 'APPROVE',
          actor_role: { id: approverRoleId, code: 'APPROVAL_CHECKER', name: 'Approval checker' },
        }),
      ],
    });
    expect(JSON.stringify(detail)).not.toContain('top-secret-proposal');
    expect(JSON.stringify(detail)).not.toContain('subject-secret');
  });

  it('uses non-enumerating detail errors for wrong company, wrong scope, missing, and denied subjects', async () => {
    const request = await seedRequest(fixture, {
      scopeType: 'BRANCH',
      scopeId: branchId,
    });
    await expect(fixture.service.detail(fixture.otherActor, request.id)).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    await sql`
      INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES (${companyId},${viewerId},'BRANCH',${branchId},'DENY',${viewerId})
    `.execute(fixture.db);
    await expect(fixture.service.detail(fixture.actor, request.id)).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    await sql`DELETE FROM user_scopes WHERE user_id=${viewerId} AND effect='DENY'`.execute(
      fixture.db,
    );
    fixture.adapter.subjects.delete(request.subjectId);
    await expect(fixture.service.detail(fixture.actor, request.id)).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    fixture.adapter.subjects.set(request.subjectId, {
      companyId,
      versionNo: 4,
      scope: { scopeType: 'BRANCH', scopeId: branchId, branchId },
      data: { label: 'Safe restored', internalSecret: 'hidden' },
    });
    fixture.adapter.deniedSubjects.add(request.subjectId);
    await expect(fixture.service.detail(fixture.actor, request.id)).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
  });

  it('fails closed when the persisted subject adapter is unavailable', async () => {
    const request = await seedRequest(fixture, {
      subjectType: 'unknown.subject',
      addSubject: false,
    });
    await expect(fixture.service.detail(fixture.actor, request.id)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
  });

  it('distinguishes SLA overdue from effective expiration without materializing state', async () => {
    const overdue = await seedRequest(fixture, {
      requestedAt: '2026-09-13T00:00:00.000Z',
      slaDueAt: '2026-09-13T00:30:00.000Z',
    });
    const expired = await seedRequest(fixture, {
      requestedAt: '2026-09-12T00:00:00.000Z',
      slaDueAt: '2026-09-12T00:30:00.000Z',
      expiresAt: '2026-09-12T02:00:00.000Z',
    });
    expect((await fixture.service.detail(fixture.actor, overdue.id)).data).toMatchObject({
      status: 'PENDING',
      effective_status: 'PENDING',
      is_overdue: true,
      is_expired: false,
      is_actionable: true,
    });
    expect((await fixture.service.detail(fixture.actor, expired.id)).data).toMatchObject({
      status: 'PENDING',
      effective_status: 'EXPIRED',
      is_overdue: false,
      is_expired: true,
      is_actionable: false,
      permitted_actions: [],
    });
    const persisted = await sql<{ status: string }>`
      SELECT status FROM approval_requests WHERE id=${expired.id}
    `.execute(fixture.db);
    expect(persisted.rows[0]?.status).toBe('PENDING');
  });

  it('sets a version ETag and returns the locked envelopes and pagination links', async () => {
    const request = await seedRequest(fixture, { status: 'APPROVED', versionNo: 4 });
    const header = vi.fn();
    const reply = { header } as unknown as FastifyReply;
    const httpRequest = {
      actor: fixture.actor,
      id: fixture.actor.requestId,
      url: '/api/v1/approval-requests?visibility=ALL_VISIBLE&page_size=1',
    } as AuthenticatedRequest;
    const list = await fixture.controller.list(httpRequest, {
      visibility: 'ALL_VISIBLE',
      page_size: '1',
    });
    expect(list.meta).toMatchObject({ page_size: 1 });
    expect(list.links?.self).toContain('/api/v1/approval-requests');
    const detail = await fixture.controller.detail(httpRequest, request.id, reply);
    expect(detail.data).toMatchObject({ id: request.id, version_no: 4 });
    expect(header).toHaveBeenCalledWith('ETag', '"v4"');
  });

  it('rejects incompatible cursor sort and conflicting compatibility aliases', async () => {
    const canonical = await seedRequest(fixture, {
      status: 'APPROVED',
      requestedAt: '2026-09-14T08:00:00.000Z',
    });
    await seedRequest(fixture, {
      status: 'APPROVED',
      requestedAt: '2026-09-12T23:59:00.000Z',
    });
    const first = await fixture.service.list(fixture.actor, listQuery({ pageSize: 1 }));
    if (!first.nextCursor) throw new Error('Expected a pagination cursor');
    await expect(
      fixture.service.list(
        fixture.actor,
        listQuery({ cursor: first.nextCursor, sort: 'requested_at' }),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const request = {
      actor: fixture.actor,
      id: fixture.actor.requestId,
      url: '/api/v1/approval-requests',
    } as AuthenticatedRequest;
    const canonicalResult = await fixture.controller.list(request, {
      limit: '1',
      requested_from: '2026-09-14T08:00:00.000Z',
      requested_to: '2026-09-14T08:00:00.000Z',
      visibility: 'ALL_VISIBLE',
    });
    expect(canonicalResult.data.map((item) => item.id)).toEqual([canonical.id]);
    await expect(
      fixture.controller.list(request, { page_size: '10', limit: '20' }),
    ).rejects.toThrow();
    await expect(
      fixture.controller.list(request, {
        requested_from: '2026-09-14T08:00:00.000Z',
        requested_at_gte: '2026-09-14T09:00:00.000Z',
      }),
    ).rejects.toThrow();
    await expect(
      fixture.controller.list(request, {
        requested_to: '2026-09-14T08:00:00.000Z',
        requested_at_lte: '2026-09-14T09:00:00.000Z',
      }),
    ).rejects.toThrow();
  });
});
