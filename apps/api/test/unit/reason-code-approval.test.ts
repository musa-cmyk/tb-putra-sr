import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  type QueryResult,
} from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { AppError } from '../../src/common/contracts.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { ApprovalRequestService } from '../../src/modules/approvals/approval-request.service.js';
import { ApprovalActionService } from '../../src/modules/approvals/approval-action.service.js';
import { ApprovalReadService } from '../../src/modules/approvals/approval-read.service.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import {
  ReasonCodeProposalService,
  reasonCreationRequestSchema,
} from '../../src/modules/reason-codes/reason-code-proposal.service.js';
import {
  ReasonCodeApprovalAdapter,
  REASON_CREATION_ACTION,
  REASON_CREATION_SUBJECT,
} from '../../src/modules/reason-codes/reason-code-approval.adapter.js';
const id = (n: number) => `eb000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const maker = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 1,
  requestId: id(4),
};
const checker = { ...maker, userId: id(5), sessionId: id(6), requestId: id(7) };
const body = {
  module: 'SYNTHETIC_MODULE',
  code: 'SYNTHETIC_CODE',
  name: 'Synthetic reason',
  requires_note: true,
  requires_attachment: false,
};
type Row = Record<string, unknown>;
// Scripted query boundary only: known INSERT metadata is projected into fixture state.
// No SQL engine, database, isolation/constraint implementation or native I/O is used.
class FakeDriver implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  now = new Date('2026-11-02T20:00:00Z');
  permissions = ['admin.reason_code.create', 'approval.request.read', 'approval.action.create'];
  identity = true;
  deny = false;
  role = true;
  roleExists = true;
  failCommit = false;
  policy = [
    {
      id: id(8),
      company_id: maker.companyId,
      module: 'admin.reason_code',
      action_code: REASON_CREATION_ACTION,
      scope_type: 'COMPANY',
      scope_id: maker.companyId,
      condition_json: {} as Row,
      expires_after_minutes: 10,
      effective_from: new Date('2026-11-01T00:00:00Z'),
      effective_to: null,
      version_no: 7,
    },
  ];
  steps = [
    {
      id: id(9),
      step_no: 1,
      approver_role_id: id(10),
      min_approvals: 1,
      allow_self_approval: false,
      sla_minutes: 5,
    },
  ];
  state = {
    requests: new Map<string, Row>(),
    reasons: new Map<string, Row>(),
    actions: [] as Row[],
    audit: [] as unknown[],
    outbox: [] as unknown[],
    claims: new Map<
      string,
      { id: string; hash: string; response?: Parameters<IdempotencyService['complete']>[1] }
    >(),
  };
  private before = structuredClone(this.state);
  async init() {}
  async acquireConnection() {
    return this;
  }
  async releaseConnection() {}
  async destroy() {}
  async beginTransaction() {
    this.before = structuredClone(this.state);
  }
  async commitTransaction() {
    if (this.failCommit) throw new Error('synthetic commit failure');
  }
  async rollbackTransaction() {
    this.state = structuredClone(this.before);
  }
  private inserted(q: CompiledQuery): Row {
    const m =
      /INSERT INTO \w+\s*\(([^)]+)\)\s*VALUES\s*\(([\s\S]+?)\)\s*(?:RETURNING[\s\S]*)?$/i.exec(
        q.sql.trim(),
      );
    if (!m) throw new Error('Unsupported fixture INSERT shape');
    const names = m[1]!.split(',').map((v) => v.trim()),
      values = m[2]!.split(',').map((v) => v.trim());
    const row: Row = { version_no: 1 };
    names.forEach((name, i) => {
      const token = values[i]!,
        parameter = /^\$(\d+)/.exec(token);
      let value = parameter
        ? q.parameters[Number(parameter[1]) - 1]
        : token === 'NULL'
          ? null
          : /^-?\d+$/.test(token)
            ? Number(token)
            : token.replace(/^'|'$/g, '');
      if (token.includes('::jsonb')) value = JSON.parse(String(value));
      if (name.endsWith('_at') && typeof value === 'string') value = new Date(value);
      row[name] = value;
    });
    return row;
  }
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(q);
    const s = q.sql,
      p = q.parameters;
    let rows: unknown[] = [];
    if (s.includes('pg_advisory_xact_lock')) rows = [];
    else if (s.includes('transaction_timestamp() AS requested_at'))
      rows = [{ requested_at: this.now }];
    else if (s.includes('timestamp() AS now')) rows = [{ now: this.now }];
    else if (
      s.includes('FROM user_sessions s') ||
      s.includes('FROM users user_account') ||
      s.includes('FROM users account')
    )
      rows =
        this.identity && p.includes(maker.companyId) ? [{ id: maker.sessionId, active: true }] : [];
    else if (s.includes('bool_or'))
      rows = this.permissions.map((code) => ({ code, has_allow: true, has_deny: false }));
    else if (s.includes("SELECT 'USER'::text"))
      rows = [
        {
          source: 'USER',
          source_id: maker.userId,
          scope_type: 'COMPANY',
          scope_id: maker.companyId,
          effect: this.deny ? 'DENY' : 'ALLOW',
        },
      ];
    else if (s.includes('SELECT id FROM companies'))
      rows = p[0] === maker.companyId ? [{ id: maker.companyId }] : [];
    else if (s.includes('SELECT id,module,code,version_no FROM reason_codes')) {
      const r = this.state.reasons.get(String(p[1]));
      rows =
        r && r.company_id === p[0]
          ? [{ id: r.id, module: r.module, code: r.code, version_no: r.version_no }]
          : [];
    } else if (s.includes('SELECT EXISTS(SELECT 1 FROM reason_codes'))
      rows = [
        {
          used: [...this.state.reasons.values()].some(
            (r) =>
              r.company_id === p[0] && (r.id === p[1] || (r.module === p[2] && r.code === p[3])),
          ),
        },
      ];
    else if (s.includes('FROM approval_policies')) rows = this.policy;
    else if (s.includes('FROM approval_policy_steps')) rows = this.steps;
    else if (s.includes('FROM roles') && !s.includes('user_roles'))
      rows = this.roleExists ? [{ id: id(10) }] : [];
    else if (s.includes('FROM user_roles assignment')) rows = this.role ? [{ id: id(10) }] : [];
    else if (s.includes('FROM user_roles ur'))
      rows = this.role
        ? [
            {
              id: id(10),
              code: 'SYNTHETIC_CHECKER',
              name: 'Synthetic checker',
              system_role: false,
              effective_from: new Date('2026-11-01T00:00:00Z'),
              effective_to: null,
            },
          ]
        : [];
    else if (/INSERT INTO approval_requests/.test(s)) {
      const r = this.inserted(q);
      this.state.requests.set(String(r.id), r);
    } else if (/INSERT INTO approval_actions/.test(s)) this.state.actions.push(this.inserted(q));
    else if (/INSERT INTO reason_codes/.test(s)) {
      const r = this.inserted(q);
      if (
        [...this.state.reasons.values()].some(
          (v) =>
            v.id === r.id ||
            (v.company_id === r.company_id && v.module === r.module && v.code === r.code),
        )
      )
        throw Object.assign(new Error('synthetic unique conflict'), { code: '23505' });
      this.state.reasons.set(String(r.id), r);
      rows = [{ id: r.id, module: r.module, code: r.code, version_no: 1 }];
    } else if (/UPDATE approval_requests/.test(s)) {
      const r = this.state.requests.get(String(p.at(-1)));
      if (!r) throw new Error('Unknown fixture request');
      const set = /SET([\s\S]+?)WHERE/i.exec(s)![1]!;
      for (const m of set.matchAll(/(\w+)\s*=\s*(\$\d+(?:::\w+)?|'[^']*'|NULL)/g)) {
        let value: unknown = m[2]!.startsWith('$')
          ? p[Number(/^\$(\d+)/.exec(m[2]!)![1]) - 1]
          : m[2] === 'NULL'
            ? null
            : m[2]!.slice(1, -1);
        if (m[1]!.endsWith('_at') && typeof value === 'string') value = new Date(value);
        r[m[1]!] = value;
      }
    } else if (s.includes('FROM approval_requests request')) {
      const r = this.state.requests.get(String(p[1]));
      rows =
        r && r.company_id === p[0]
          ? [{ ...r, maker_username: 'synthetic-maker', maker_full_name: null }]
          : [];
    } else if (s.includes('FROM approval_requests')) {
      if (s.includes("status IN ('PENDING', 'IN_REVIEW')"))
        rows = [...this.state.requests.values()].filter(
          (r) =>
            r.company_id === p[0] &&
            r.subject_type === p[1] &&
            r.subject_id === p[2] &&
            r.action_code === p[3] &&
            ['PENDING', 'IN_REVIEW'].includes(String(r.status)),
        );
      else {
        const r = this.state.requests.get(String(p[1]));
        rows = r && r.company_id === p[0] ? [r] : [];
      }
    } else if (s.includes('count(*)::text AS count FROM approval_actions'))
      rows = [
        {
          count: String(
            this.state.actions.filter(
              (a) => a.approval_request_id === p[1] && a.step_no === p[2] && a.action === 'APPROVE',
            ).length,
          ),
        },
      ];
    else if (s.includes('FROM approval_actions action'))
      rows = this.state.actions
        .filter((a) => a.approval_request_id === p[1])
        .map((a) => ({ ...a, actor_username: 'synthetic-checker', actor_full_name: null }));
    else if (s.includes('FROM approval_actions'))
      rows = this.state.actions.filter(
        (a) => a.approval_request_id === p[1] && a.step_no === p[2] && a.actor_id === p[3],
      );
    else throw new Error(`Unsupported synthetic boundary: ${s.slice(0, 110)}`);
    return { rows: structuredClone(rows) as R[] };
  }
  streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('No fixture streaming');
  }
}
const databases: Kysely<DatabaseSchema>[] = [];
function fixture() {
  const d = new FakeDriver();
  const db = new Kysely<DatabaseSchema>({
    dialect: {
      createDriver: () => d,
      createAdapter: () => new PostgresAdapter(),
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createIntrospector: (k) => new PostgresIntrospector(k),
    },
  });
  databases.push(db);
  const access = new AccessPolicyService(db),
    idem = new IdempotencyService(),
    audit = new AuditService(),
    outbox = new OutboxService(),
    registry = new ApprovalSubjectAdapterRegistry();
  const adapter = new ReasonCodeApprovalAdapter(registry);
  adapter.onModuleInit();
  const claim = vi.spyOn(idem, 'claim').mockImplementation(async (_t, c) => {
    const key = `${c.companyId}:${c.actorId}:${c.scope}:${c.key}`,
      prior = d.state.claims.get(key);
    if (prior && prior.hash !== c.requestHash)
      throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Intent differs');
    if (prior?.response)
      return {
        id: prior.id,
        replay: true as const,
        responseCode: prior.response.responseCode,
        responseJson: prior.response.responseJson,
        resourceType: prior.response.resourceType,
        resourceId: prior.response.resourceId,
      };
    const idValue = prior?.id ?? id(100 + d.state.claims.size);
    d.state.claims.set(key, { id: idValue, hash: c.requestHash });
    return { id: idValue, replay: false as const };
  });
  const complete = vi.spyOn(idem, 'complete').mockImplementation(async (_t, c) => {
    const entry = [...d.state.claims.values()].find((v) => v.id === c.id);
    if (!entry) throw new Error('Missing fixture claim');
    entry.response = c;
  });
  vi.spyOn(idem, 'abandon').mockImplementation(async (_t, c) => {
    for (const [k, v] of d.state.claims) if (v.id === c) d.state.claims.delete(k);
  });
  const appendAudit = vi.spyOn(audit, 'append').mockImplementation(async (_t, a) => {
    d.state.audit.push(a);
    return id(900);
  });
  const appendOutbox = vi.spyOn(outbox, 'append').mockImplementation(async (_t, a) => {
    d.state.outbox.push(a);
    return id(901);
  });
  const requests = new ApprovalRequestService(db, registry, access, idem, audit, outbox);
  return {
    d,
    db,
    adapter,
    claim,
    complete,
    appendAudit,
    appendOutbox,
    propose: new ReasonCodeProposalService(db, access, idem, requests),
    actions: new ApprovalActionService(db, registry, access, idem, audit, outbox),
    read: new ApprovalReadService(db, registry, access),
  };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
  vi.restoreAllMocks();
});
describe('F0B-ADAPTER-001 reason creation through actual core services with synthetic query boundary', () => {
  it('queues an immutable proposal, renders canonical review, activates only on final independent approval and replays both original receipts', async () => {
    const f = fixture();
    const queued = await f.propose.propose(maker, 'proposal', body);
    expect(f.d.state.reasons.size).toBe(0);
    expect(f.d.state.requests.size).toBe(1);
    const before = structuredClone(f.d.state.requests.get(queued.approval_request_id)!);
    expect(before).toMatchObject({
      subject_type: REASON_CREATION_SUBJECT,
      action_code: REASON_CREATION_ACTION,
      subject_version_no: null,
      approval_policy_version_no: 7,
    });
    expect(before.proposed_payload_json).toEqual({
      ...body,
      reason_code_id: queued.reason_code_id,
    });
    const review = await f.read.detail(checker, queued.approval_request_id);
    expect(review.data.proposed_change).toEqual(before.proposed_payload_json);
    expect(review.data.current_subject).toMatchObject({
      reason_code_id: queued.reason_code_id,
      created: false,
    });
    f.d.policy = []; // A committed request retains its frozen policy, not later config.
    const result = await f.actions.record(checker, queued.approval_request_id, 'approve', {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    expect(result.approval.status).toBe('APPROVED');
    expect(f.d.state.reasons.size).toBe(1);
    expect(f.d.state.reasons.get(queued.reason_code_id)).toMatchObject(body);
    expect(await f.propose.propose(maker, 'proposal', body)).toEqual(queued);
    expect(
      await f.actions.record(checker, queued.approval_request_id, 'approve', {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).toEqual(result);
    expect(f.d.state.actions).toHaveLength(1);
    const after = f.d.state.requests.get(queued.approval_request_id)!;
    for (const k of ['proposed_payload_json', 'policy_snapshot_json', 'subject_id', 'requested_by'])
      expect(after[k]).toEqual(before[k]);
    expect(f.d.state.audit).toEqual(
      expect.arrayContaining([expect.objectContaining({ action: 'admin.reason_code.created' })]),
    );
    expect(f.d.state.outbox).toEqual(
      expect.arrayContaining([expect.objectContaining({ eventType: 'admin.reason_code.created' })]),
    );
  });
  it('fails closed for missing/ambiguous/unknown-condition policies, missing roles and self-approval configuration without effective masters', async () => {
    for (const mode of ['missing', 'multiple', 'condition', 'role', 'self'] as const) {
      const f = fixture();
      if (mode === 'missing') f.d.policy = [];
      if (mode === 'multiple') f.d.policy.push({ ...f.d.policy[0]!, id: id(99) });
      if (mode === 'condition') f.d.policy[0]!.condition_json = { unknown: true };
      if (mode === 'role') f.d.roleExists = false;
      if (mode === 'self') f.d.steps[0]!.allow_self_approval = true;
      await expect(f.propose.propose(maker, 'proposal', body)).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
      });
      expect(f.d.state.reasons.size).toBe(0);
      expect(f.d.state.requests.size).toBe(0);
      expect(f.d.state.claims.size).toBe(0);
    }
  });
  it('uses current company/permission and preserves the prospective subject on immutable RETURNED resubmission', async () => {
    const f = fixture();
    const first = await f.propose.propose(maker, 'first', body);
    await expect(
      f.read.detail({ ...checker, companyId: id(70) }, first.approval_request_id),
    ).rejects.toMatchObject({ status: 404 });
    await f.actions.record(checker, first.approval_request_id, 'return', {
      action: 'RETURN',
      expectedVersion: 1,
      comment: 'Synthetic revision needed',
    });
    const original = structuredClone(f.d.state.requests.get(first.approval_request_id)!);
    const second = await f.propose.propose(maker, 'second', {
      ...body,
      name: 'Synthetic revision',
      supersedes_approval_request_id: first.approval_request_id,
    });
    expect(second.reason_code_id).toBe(first.reason_code_id);
    expect(second.approval_request_id).not.toBe(first.approval_request_id);
    expect(f.d.state.requests.get(first.approval_request_id)).toEqual(original);
    expect(f.d.state.reasons.size).toBe(0);
    await expect(
      f.propose.propose(maker, 'second', { ...body, name: 'Changed intent' }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    f.d.permissions = [];
    await expect(f.propose.propose(maker, 'second', body)).rejects.toMatchObject({ status: 403 });
    expect(reasonCreationRequestSchema.safeParse({ ...body, reason_code_id: id(77) }).success).toBe(
      false,
    );
    expect(
      reasonCreationRequestSchema.safeParse({ ...body, effective_from: '2027-01-01' }).success,
    ).toBe(false);
  });
  it('retains canonical checker/version/scope/expiry guards and never activates on rejection, return, cancellation or expiry', async () => {
    for (const mode of [
      'self',
      'version',
      'scope',
      'role',
      'permission',
      'REJECT',
      'RETURN',
      'CANCEL',
      'expiry',
    ] as const) {
      const f = fixture();
      const q = await f.propose.propose(maker, 'proposal', body);
      if (mode === 'scope') f.d.deny = true;
      if (mode === 'role') f.d.role = false;
      if (mode === 'permission') f.d.permissions = [];
      if (mode === 'expiry') f.d.now = new Date('2026-11-03T00:00:00Z');
      const action = ['REJECT', 'RETURN', 'CANCEL'].includes(mode)
        ? (mode as 'REJECT' | 'RETURN' | 'CANCEL')
        : 'APPROVE';
      const promise = f.actions.record(
        mode === 'self' ? maker : checker,
        q.approval_request_id,
        'act',
        { action, expectedVersion: mode === 'version' ? 2 : 1, comment: 'Synthetic review' },
      );
      if (action === 'APPROVE')
        await expect(promise).rejects.toMatchObject({
          code:
            mode === 'version'
              ? 'VERSION_CONFLICT'
              : mode === 'scope'
                ? 'SCOPE_FORBIDDEN'
                : mode === 'expiry'
                  ? 'STATE_CONFLICT'
                  : 'FORBIDDEN',
        });
      else await promise;
      expect(f.d.state.reasons.size).toBe(0);
      if (mode === 'expiry')
        expect(f.d.state.requests.get(q.approval_request_id)!.status).toBe('EXPIRED');
    }
  });
  it('revalidates uniqueness at activation and rolls back action/master/audit/outbox on domain evidence or commit failure', async () => {
    for (const mode of ['duplicate', 'audit', 'outbox', 'receipt', 'commit'] as const) {
      const f = fixture();
      const q = await f.propose.propose(maker, 'proposal', body);
      if (mode === 'duplicate')
        f.d.state.reasons.set(id(88), {
          ...body,
          id: id(88),
          company_id: maker.companyId,
          version_no: 1,
        });
      if (mode === 'audit') {
        const append = f.appendAudit.getMockImplementation()!;
        f.appendAudit.mockImplementation(async (trx, entry) => {
          if (entry.action === 'admin.reason_code.created')
            throw new Error('synthetic audit failure');
          return append(trx, entry);
        });
      }
      if (mode === 'outbox') {
        const append = f.appendOutbox.getMockImplementation()!;
        f.appendOutbox.mockImplementation(async (trx, entry) => {
          if (entry.eventType === 'admin.reason_code.created')
            throw new Error('synthetic outbox failure');
          return append(trx, entry);
        });
      }
      if (mode === 'receipt')
        f.complete.mockRejectedValueOnce(new Error('synthetic receipt failure'));
      if (mode === 'commit') f.d.failCommit = true;
      const outcome = f.actions.record(checker, q.approval_request_id, 'approve', {
        action: 'APPROVE',
        expectedVersion: 1,
      });
      if (mode === 'duplicate')
        await expect(outcome).rejects.toMatchObject({
          code: 'STATE_CONFLICT',
          message: 'Reason module/code or identity is unavailable',
        });
      else await expect(outcome).rejects.toThrow(`synthetic ${mode} failure`);
      expect(f.d.state.reasons.has(q.reason_code_id)).toBe(false);
      expect(f.d.state.actions).toHaveLength(0);
      expect(f.d.state.requests.get(q.approval_request_id)!.status).toBe('PENDING');
    }
  });
});
