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
import { PaymentMethodNameProposalService } from '../../src/modules/payments/payment-method-name-proposal.service.js';
import {
  PaymentMethodNameApprovalAdapter,
  PAYMENT_METHOD_NAME_ACTION,
  PAYMENT_METHOD_NAME_SUBJECT,
} from '../../src/modules/payments/payment-method-name-approval.adapter.js';
import { PaymentMethodNameProposalController } from '../../src/modules/payments/payment-method-name-proposal.controller.js';
const id = (n: number) => `eb000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const maker = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 1,
  requestId: id(4),
};
const checker = { ...maker, userId: id(5), sessionId: id(6), requestId: id(7) };
const target = id(40);
const body = {
  name: 'Tunai toko',
  comment: 'Koreksi salah ketik',
  meaning_unchanged: true,
  expected_version: 7,
};
const initialMethod = {
  id: target,
  company_id: maker.companyId,
  code: 'CASH',
  name: 'Tunia toko',
  method_type: 'CASH',
  requires_reference: false,
  creates_receivable: false,
  creates_deposit: false,
  settlement_account_code: null,
  active: true,
  version_no: 7,
};
type Row = Record<string, unknown>;
// Scripted query boundary only: known INSERT metadata is projected into fixture state.
// No SQL engine, database, isolation/constraint implementation or native I/O is used.
class FakeDriver implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  now = new Date('2026-11-02T20:00:00Z');
  permissions = ['master.payment_method.update', 'approval.request.read', 'approval.action.create'];
  identity = true;
  deny = false;
  role = true;
  roleExists = true;
  failCommit = false;
  policy = [
    {
      id: id(8),
      company_id: maker.companyId,
      module: 'master.payment_method',
      action_code: PAYMENT_METHOD_NAME_ACTION,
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
    methods: new Map<string, Row>([[target, { ...initialMethod }]]),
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
    else if (s.includes('SELECT selected_branch_id'))
      rows = this.identity
        ? [{ selected_branch_id: null, selected_warehouse_id: null, selected_counter_id: null }]
        : [];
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
    else if (s.includes('FROM payment_methods m')) {
      const v = this.state.methods.get(String(p[1]));
      rows = v && v.company_id === p[0] ? [v] : [];
    } else if (s.includes('SELECT id FROM payment_methods')) {
      const v = this.state.methods.get(String(p[1]));
      rows = v && v.company_id === p[0] ? [{ id: v.id }] : [];
    } else if (s.includes('FROM approval_policies')) rows = this.policy;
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
    else if (s.startsWith('UPDATE payment_methods')) {
      const v = this.state.methods.get(String(p[3]));
      if (v && v.company_id === p[2] && v.version_no === p[4] && v.name === p[5]) {
        v.name = p[0];
        v.version_no = Number(v.version_no) + 1;
        rows = [{ id: v.id, name: v.name, version_no: v.version_no }];
      }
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
      if (s.includes('proposed_payload_json='))
        rows = [...this.state.requests.values()]
          .filter(
            (v) =>
              v.company_id === p[0] &&
              v.subject_type === p[1] &&
              v.subject_id === p[2] &&
              v.action_code === p[3] &&
              v.scope_id === p[4] &&
              v.subject_version_no === p[5] &&
              ['PENDING', 'IN_REVIEW'].includes(String(v.status)) &&
              (!v.expires_at || Number(v.expires_at) > this.now.getTime()) &&
              JSON.stringify(v.proposed_payload_json) === p[6],
          )
          .map((v) => ({ id: v.id }));
      else if (s.includes("proposed_payload_json->>'name'"))
        rows = [...this.state.requests.values()]
          .filter(
            (v) =>
              v.company_id === p[0] &&
              v.id === p[1] &&
              v.document_no === p[2] &&
              v.requested_by === p[3] &&
              v.subject_type === p[4] &&
              v.subject_id === p[5] &&
              v.action_code === p[6] &&
              v.scope_id === p[7] &&
              v.subject_version_no === p[8] &&
              (v.proposed_payload_json as Row).name === p[9] &&
              (v.proposed_payload_json as Row).comment === p[10],
          )
          .map((v) => ({ id: v.id }));
      else if (s.includes("status IN ('PENDING', 'IN_REVIEW')"))
        rows = [...this.state.requests.values()].filter(
          (v) =>
            v.company_id === p[0] &&
            v.subject_type === p[1] &&
            v.subject_id === p[2] &&
            v.action_code === p[3] &&
            ['PENDING', 'IN_REVIEW'].includes(String(v.status)),
        );
      else {
        const v = this.state.requests.get(String(p[1]));
        rows = v && v.company_id === p[0] ? [v] : [];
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
  d.now = new Date('2026-11-07T23:00:00Z');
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
  const adapter = new PaymentMethodNameApprovalAdapter(registry, access);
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
        ...(prior.response.resourceType === undefined
          ? {}
          : { resourceType: prior.response.resourceType }),
        ...(prior.response.resourceId === undefined
          ? {}
          : { resourceId: prior.response.resourceId }),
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
    propose: new PaymentMethodNameProposalService(db, access, idem, requests, adapter),
    actions: new ApprovalActionService(db, registry, access, idem, audit, outbox),
    read: new ApprovalReadService(db, registry, access),
  };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
  vi.restoreAllMocks();
});

const propose = (f: ReturnType<typeof fixture>, key = 'proposal', value: unknown = body) =>
  f.propose.propose(maker, target, key, 7, value);
describe('Name correction through unchanged actual F0-B services, synthetic query boundary only', () => {
  it('queues immutable versioned COMPANY proposal, reviews, approves name only, and replays original receipts after approval', async () => {
    const f = fixture(),
      queued = await propose(f),
      request = structuredClone(f.d.state.requests.get(queued.approval_request_id)!);
    expect(f.d.state.methods.get(target)).toEqual(initialMethod);
    expect(request).toMatchObject({
      subject_type: PAYMENT_METHOD_NAME_SUBJECT,
      subject_id: target,
      subject_version_no: 7,
      scope_type: 'COMPANY',
      scope_id: maker.companyId,
      action_code: PAYMENT_METHOD_NAME_ACTION,
    });
    expect(request.proposed_payload_json).toEqual({
      ...body,
      method_id: target,
      previous_name: initialMethod.name,
    });
    expect((await f.read.detail(checker, queued.approval_request_id)).data.proposed_change).toEqual(
      request.proposed_payload_json,
    );
    f.d.policy = []; // A request uses its captured policy, not subsequently edited configuration.
    const approved = await f.actions.record(checker, queued.approval_request_id, 'approve', {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    expect(approved.approval.status).toBe('APPROVED');
    expect(f.d.state.methods.get(target)).toEqual({
      ...initialMethod,
      name: body.name,
      version_no: 8,
    });
    expect(await propose(f)).toEqual(queued);
    expect(
      await f.actions.record(checker, queued.approval_request_id, 'approve', {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).toEqual(approved);
    expect(f.d.state.actions).toHaveLength(1);
    const historical = await f.read.detail(checker, queued.approval_request_id);
    expect(historical.data.proposed_change).toEqual(request.proposed_payload_json);
    expect(historical.data.current_subject).toMatchObject({ name: body.name, version_no: 8 });
    expect(f.d.state.requests.get(queued.approval_request_id)!.policy_snapshot_json).toEqual(
      request.policy_snapshot_json,
    );
    expect(f.d.state.audit).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'master.payment_method.updated' }),
      ]),
    );
    expect(
      f.d.state.outbox.filter((v) => (v as Row).eventType === 'master.payment_method.updated'),
    ).toHaveLength(1);
  });
  for (const outcome of ['REJECT', 'RETURN', 'CANCEL'] as const)
    it(outcome + ' leaves method/history unchanged and never invokes activation', async () => {
      const f = fixture(),
        q = await propose(f),
        activate = vi.spyOn(f.adapter, 'activateApprovedProposal');
      await f.actions.record(checker, q.approval_request_id, outcome, {
        action: outcome,
        expectedVersion: 1,
        comment: 'Synthetic decision',
      });
      expect(activate).not.toHaveBeenCalled();
      expect(f.d.state.methods.get(target)).toEqual(initialMethod);
      await expect(
        f.actions.record(checker, q.approval_request_id, 'again', {
          action: 'APPROVE',
          expectedVersion: 2,
        }),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    });
  it('materializes due expiry using core DB time, without name update or checker activation', async () => {
    const f = fixture(),
      q = await propose(f),
      r = f.d.state.requests.get(q.approval_request_id)!;
    f.d.now = new Date(r.expires_at as Date);
    const activate = vi.spyOn(f.adapter, 'activateApprovedProposal');
    await expect(
      f.actions.record(checker, q.approval_request_id, 'expired', {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect(f.d.state.requests.get(q.approval_request_id)!.status).toBe('EXPIRED');
    expect(activate).not.toHaveBeenCalled();
    expect(f.d.state.methods.get(target)).toEqual(initialMethod);
  });
  it('resubmits RETURNED through a new immutable request and explicit supersedes lineage', async () => {
    const f = fixture(),
      q = await propose(f);
    await f.actions.record(checker, q.approval_request_id, 'return', {
      action: 'RETURN',
      expectedVersion: 1,
      comment: 'Revise comment',
    });
    const previous = structuredClone(f.d.state.requests.get(q.approval_request_id));
    const next = await propose(f, 'new-intent', {
      ...body,
      comment: 'Revised reason',
      supersedes_approval_request_id: q.approval_request_id,
    });
    expect(next.approval_request_id).not.toBe(q.approval_request_id);
    expect(f.d.state.requests.get(next.approval_request_id)!.supersedes_approval_request_id).toBe(
      q.approval_request_id,
    );
    expect(f.d.state.requests.get(q.approval_request_id)).toEqual(previous);
    expect(f.d.state.methods.get(target)).toEqual(initialMethod);
  });
  for (const mode of ['missing', 'multiple', 'condition', 'role'] as const)
    it('fails closed for ' + mode + ' policy setup with zero proposal effects', async () => {
      const f = fixture();
      if (mode === 'missing') f.d.policy = [];
      if (mode === 'multiple') f.d.policy.push({ ...f.d.policy[0]!, id: id(99) });
      if (mode === 'condition') f.d.policy[0]!.condition_json = { unknown: true };
      if (mode === 'role') f.d.roleExists = false;
      await expect(propose(f)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      expect(f.d.state.requests.size).toBe(0);
      expect(f.d.state.claims.size).toBe(0);
      expect(f.d.state.methods.get(target)).toEqual(initialMethod);
    });
  it('honors snapshotted checker separation instead of imposing or bypassing a new global rule', async () => {
    const f = fixture(),
      q = await propose(f);
    await expect(
      f.actions.record(maker, q.approval_request_id, 'self', {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ status: 403 });
    const g = fixture();
    g.d.steps[0]!.allow_self_approval = true;
    const self = await propose(g);
    expect(
      (
        await g.actions.record(maker, self.approval_request_id, 'self-policy', {
          action: 'APPROVE',
          expectedVersion: 1,
        })
      ).approval.status,
    ).toBe('APPROVED');
  });
  it('does not activate until all captured min approvals and steps are complete', async () => {
    const f = fixture();
    f.d.steps[0]!.min_approvals = 2;
    f.d.steps.push({ ...f.d.steps[0]!, id: id(50), step_no: 2, min_approvals: 1 });
    const q = await propose(f),
      first = await f.actions.record(checker, q.approval_request_id, 'first', {
        action: 'APPROVE',
        expectedVersion: 1,
      });
    expect(first.approval.status).toBe('IN_REVIEW');
    expect(f.d.state.methods.get(target)).toEqual(initialMethod);
    const second = await f.actions.record(
      { ...checker, userId: id(51) },
      q.approval_request_id,
      'second',
      { action: 'APPROVE', expectedVersion: 2 },
    );
    expect(second.approval.current_step_no).toBe(2);
    expect(f.d.state.methods.get(target)).toEqual(initialMethod);
    const final = await f.actions.record(checker, q.approval_request_id, 'last', {
      action: 'APPROVE',
      expectedVersion: 3,
    });
    expect(final.approval.status).toBe('APPROVED');
    expect(f.d.state.methods.get(target)!.version_no).toBe(8);
  });
  for (const mode of ['session', 'permission', 'scope', 'role'] as const)
    it('rechecks current ' + mode + ' before action and leaves subject untouched', async () => {
      const f = fixture(),
        q = await propose(f);
      if (mode === 'session') f.d.identity = false;
      if (mode === 'permission') f.d.permissions = ['master.payment_method.update'];
      if (mode === 'scope') f.d.deny = true;
      if (mode === 'role') f.d.role = false;
      await expect(
        f.actions.record(checker, q.approval_request_id, 'denied', {
          action: 'APPROVE',
          expectedVersion: 1,
        }),
      ).rejects.toThrow();
      expect(f.d.state.methods.get(target)).toEqual(initialMethod);
      expect(f.d.state.actions).toHaveLength(0);
    });
  it('rejects stale subject/request versions and never grants a new stale terminal exception', async () => {
    const f = fixture(),
      q = await propose(f);
    await expect(
      f.actions.record(checker, q.approval_request_id, 'old-request', {
        action: 'APPROVE',
        expectedVersion: 2,
      }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    f.d.state.methods.get(target)!.version_no = 8;
    for (const action of ['APPROVE', 'RETURN', 'CANCEL'] as const)
      await expect(
        f.actions.record(checker, q.approval_request_id, action, {
          action,
          expectedVersion: 1,
          comment: 'Synthetic',
        }),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(f.d.state.methods.get(target)!.name).toBe(initialMethod.name);
  });
  for (const fail of ['audit', 'outbox', 'commit'] as const)
    it('rolls back final approval and subject mutation on ' + fail + ' failure', async () => {
      const f = fixture(),
        q = await propose(f);
      if (fail === 'audit') f.appendAudit.mockRejectedValueOnce(Error('synthetic audit'));
      if (fail === 'outbox') f.appendOutbox.mockRejectedValueOnce(Error('synthetic outbox'));
      if (fail === 'commit') f.d.failCommit = true;
      await expect(
        f.actions.record(checker, q.approval_request_id, 'failure', {
          action: 'APPROVE',
          expectedVersion: 1,
        }),
      ).rejects.toThrow();
      expect(f.d.state.methods.get(target)).toEqual(initialMethod);
      expect(f.d.state.requests.get(q.approval_request_id)!.status).toBe('PENDING');
      expect(f.d.state.actions).toHaveLength(0);
    });
  it('rejects changed intent and duplicate open requests rather than editing a frozen proposal', async () => {
    const f = fixture();
    await propose(f);
    await expect(propose(f, 'proposal', { ...body, comment: 'Different' })).rejects.toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
    });
    await expect(propose(f, 'another')).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect(f.d.state.requests.size).toBe(1);
  });
  it('checks permission before receipt replay and rejects forged supersedes lineage', async () => {
    const f = fixture();
    await propose(f);
    f.d.permissions = [];
    await expect(propose(f)).rejects.toMatchObject({ status: 403 });
    const g = fixture();
    await expect(
      propose(g, 'lineage', { ...body, supersedes_approval_request_id: id(999) }),
    ).rejects.toThrow();
    expect(g.d.state.requests.size).toBe(0);
  });
  it('validates controller If-Match and returns only a queued no-store receipt', async () => {
    const f = fixture(),
      c = new PaymentMethodNameProposalController(f.propose),
      reply = { header: vi.fn().mockReturnThis() };
    await expect(
      c.propose({ actor: maker, headers: {} } as never, target, 'k', body, reply as never),
    ).rejects.toThrow();
    const result = await c.propose(
      { actor: maker, id: maker.requestId, headers: { 'if-match': '"v7"' } } as never,
      target,
      'k',
      body,
      reply as never,
    );
    expect(result.data.status).toBe('PENDING');
    expect(reply.header).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(f.d.state.methods.get(target)).toEqual(initialMethod);
  });
});
