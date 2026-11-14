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
import { OrganizationCreationService } from '../../src/modules/organization-context/organization-creation.service.js';
import { OrganizationCreationAdapter } from '../../src/modules/organization-context/organization-creation.adapter.js';
import { organizationCreationRequestSchema } from '../../src/modules/organization-context/organization-creation.js';
import type { OrganizationKind } from '../../src/modules/organization-context/organization-read.service.js';
const id = (n: number) => `eb000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const maker = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 1,
  requestId: id(4),
};
const checker = { ...maker, userId: id(5), sessionId: id(6), requestId: id(7) };
const branchId = id(30),
  warehouseId = id(31);
const definition = (kind: OrganizationKind) =>
  kind === 'branch'
    ? { code: 'NEW', name: 'Synthetic location', address_json: { line: 'Synthetic address' } }
    : kind === 'warehouse'
      ? {
          code: 'NEW',
          name: 'Synthetic warehouse',
          branch_id: branchId,
          address_json: { line: 'Synthetic address' },
          allow_sales_issue: false,
        }
      : {
          code: 'NEW',
          name: 'Synthetic counter',
          branch_id: branchId,
          default_warehouse_id: warehouseId,
        };
type Row = Record<string, unknown>;
// Scripted query boundary only: known INSERT metadata is projected into fixture state.
// No SQL engine, database, isolation/constraint implementation or native I/O is used.
class FakeDriver implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  now = new Date('2026-11-02T20:00:00Z');
  permissions = [
    'admin.branch.create',
    'admin.warehouse.create',
    'admin.counter.create',
    'approval.request.read',
    'approval.action.create',
  ];
  branchActive = true;
  warehouseActive = true;
  identity = true;
  deny = false;
  role = true;
  roleExists = true;
  failCommit = false;
  policy = [
    {
      id: id(8),
      company_id: maker.companyId,
      module: 'admin.branch',
      action_code: 'admin.branch.create',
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
    organizations: new Map<string, Row>(),
    anchors: new Map<string, Row>(),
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
      /INSERT INTO [\w"]+\s*\(([^)]+)\)\s*VALUES\s*\(([\s\S]+?)\)\s*(?:RETURNING[\s\S]*)?$/i.exec(
        q.sql.trim(),
      );
    if (!m) throw new Error('Unsupported fixture INSERT shape');
    const names = m[1]!.split(',').map((v) => v.trim().replaceAll('"', '')),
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
    else if (s.includes('INSERT INTO organization_creation_subjects')) {
      const r = this.inserted(q);
      this.state.anchors.set(String(r.id), r);
    } else if (s.includes('SELECT id,company_id,kind,code,branch_id,default_warehouse_id')) {
      const a = this.state.anchors.get(String(p[1]));
      if (a && a.company_id === p[0] && a.kind === p[2])
        rows = [
          {
            id: a.id,
            company_id: a.company_id,
            kind: a.kind,
            code: a.code,
            branch_id: a.branch_id,
            default_warehouse_id: a.default_warehouse_id,
          },
        ];
    } else if (s.includes('SELECT version_no FROM')) {
      const r = this.state.organizations.get(String(p[1]));
      if (r && r.company_id === p[0]) rows = [{ version_no: r.version_no }];
    } else if (s.includes('FROM branches') && !s.includes('SELECT EXISTS')) {
      if (
        p[0] === maker.companyId &&
        p[1] === branchId &&
        (!s.includes('active=true') || this.branchActive)
      )
        rows = [{ id: branchId }];
    } else if (s.includes('FROM warehouses') && !s.includes('SELECT EXISTS')) {
      const allowed = p[0] === maker.companyId && p.includes(warehouseId);
      if (allowed && (!s.includes('active=true') || this.warehouseActive))
        rows = [{ id: warehouseId, branch_id: branchId }];
    } else if (s.includes('JOIN approval_requests a ON')) {
      const [subject, action, company, kind, code, own, branch] = p;
      rows = [
        {
          used: [...this.state.anchors.values()].some(
            (o) =>
              o.id !== own &&
              o.company_id === company &&
              o.kind === kind &&
              o.code === code &&
              (kind !== 'counter' || o.branch_id === branch) &&
              [...this.state.requests.values()].some(
                (a) =>
                  a.company_id === company &&
                  a.subject_id === o.id &&
                  a.subject_type === subject &&
                  a.action_code === action &&
                  !['REJECTED', 'CANCELLED'].includes(String(a.status)) &&
                  ![...this.state.requests.values()].some(
                    (n) =>
                      n.company_id === a.company_id && n.supersedes_approval_request_id === a.id,
                  ),
              ),
          ),
        },
      ];
    } else if (s.includes('SELECT EXISTS(SELECT 1 FROM approval_requests')) {
      rows = [
        {
          used: [...this.state.requests.values()].some(
            (r) => r.company_id === p[0] && r.supersedes_approval_request_id === p[1],
          ),
        },
      ];
    } else if (s.includes('SELECT EXISTS(SELECT 1 FROM "')) {
      const kind = s.includes('"branches"')
        ? 'branch'
        : s.includes('"warehouses"')
          ? 'warehouse'
          : 'counter';
      rows = [
        {
          used: [...this.state.organizations.values()].some(
            (r) =>
              r.kind === kind &&
              r.company_id === p[0] &&
              (r.id === p[1] || (r.code === p[2] && (kind !== 'counter' || r.branch_id === p[3]))),
          ),
        },
      ];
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
    else if (/INSERT INTO "(?:branches|warehouses|counters)"/.test(s)) {
      const r = this.inserted(q);
      r.kind = s.includes('"branches"')
        ? 'branch'
        : s.includes('"warehouses"')
          ? 'warehouse'
          : 'counter';
      this.state.organizations.set(String(r.id), r);
      rows = [{ id: r.id, code: r.code, name: r.name, version_no: 1 }];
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
function fixture(kind: OrganizationKind = 'branch') {
  const d = new FakeDriver();
  d.policy[0]!.module = `admin.${kind}`;
  d.policy[0]!.action_code = `admin.${kind}.create`;
  d.policy[0]!.scope_type =
    kind === 'branch' ? 'COMPANY' : kind === 'warehouse' ? 'BRANCH' : 'WAREHOUSE';
  d.policy[0]!.scope_id =
    kind === 'branch' ? maker.companyId : kind === 'warehouse' ? branchId : warehouseId;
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
  const adapter = new OrganizationCreationAdapter(kind, registry, access);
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
    propose: new OrganizationCreationService(db, access, idem, requests, registry),
    actions: new ApprovalActionService(db, registry, access, idem, audit, outbox),
    read: new ApprovalReadService(db, registry, access),
  };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
  vi.restoreAllMocks();
});

describe('PRD-ADM-007 / BR-02.04 organization creation via real F0-B with fake SQL boundary', () => {
  it.each(['branch', 'warehouse', 'counter'] as const)(
    'keeps %s nonoperational until final independent approval and replays immutable receipts',
    async (kind) => {
      const f = fixture(kind),
        body = definition(kind);
      const q = await f.propose.propose(maker, kind, 'new', body);
      expect(f.d.state.organizations.size).toBe(0);
      expect(f.d.state.anchors.size).toBe(1);
      const original = structuredClone(f.d.state.requests.get(q.approval_request_id)!);
      expect(original).toMatchObject({
        subject_type: `admin.${kind}_creation`,
        subject_version_no: null,
        status: 'PENDING',
      });
      const review = await f.read.detail(checker, q.approval_request_id);
      expect(review.data.current_subject).toMatchObject({ kind, created: false, code: body.code });
      expect(review.data.proposed_change).toEqual({ ...body, organization_id: q.organization_id });
      const result = await f.actions.record(checker, q.approval_request_id, 'approve', {
        action: 'APPROVE',
        expectedVersion: 1,
      });
      expect(result.approval.status).toBe('APPROVED');
      expect(f.d.state.organizations.get(q.organization_id)).toMatchObject(body);
      expect(await f.propose.propose(maker, kind, 'new', body)).toEqual(q);
      expect(
        await f.actions.record(checker, q.approval_request_id, 'approve', {
          action: 'APPROVE',
          expectedVersion: 1,
        }),
      ).toEqual(result);
      expect(f.d.state.organizations.size).toBe(1);
      expect(f.d.state.actions).toHaveLength(1);
      const after = f.d.state.requests.get(q.approval_request_id)!;
      for (const key of [
        'proposed_payload_json',
        'policy_snapshot_json',
        'subject_id',
        'requested_by',
      ])
        expect(after[key]).toEqual(original[key]);
      expect(f.d.state.audit).toContainEqual(
        expect.objectContaining({ action: `admin.${kind}.created` }),
      );
      expect(f.d.state.outbox).toContainEqual(
        expect.objectContaining({ eventType: `admin.${kind}.created` }),
      );
      expect(
        f.d.queries.some(
          (v) =>
            v.sql.includes('pg_advisory_xact_lock') &&
            String(v.parameters[0]).includes(`organization-create:${maker.companyId}:${kind}:`),
        ),
      ).toBe(true);
    },
  );
  it.each(['REJECT', 'CANCEL'] as const)(
    'reserves pending code and releases only canonical %s without deleting history',
    async (action) => {
      const f = fixture(),
        body = definition('branch');
      const q = await f.propose.propose(maker, 'branch', 'first', body);
      await expect(f.propose.propose(maker, 'branch', 'second', body)).rejects.toMatchObject({
        fieldErrors: expect.arrayContaining([expect.objectContaining({ code: 'NOT_AVAILABLE' })]),
      });
      expect(f.d.state.anchors.size).toBe(1);
      await f.actions.record(checker, q.approval_request_id, 'stop', {
        action,
        expectedVersion: 1,
        comment: 'Synthetic cancellation or rejection',
      });
      const next = await f.propose.propose(maker, 'branch', 'second', body);
      expect(next.organization_id).not.toBe(q.organization_id);
      expect(f.d.state.requests.size).toBe(2);
      expect(f.d.state.requests.get(q.approval_request_id)!.status).toBe(
        action === 'REJECT' ? 'REJECTED' : 'CANCELLED',
      );
      expect(f.d.state.organizations.size).toBe(0);
      expect(
        f.d.queries.some((v) => v.sql.includes("a.status NOT IN ('REJECTED','CANCELLED')")),
      ).toBe(true);
    },
  );
  it('retains RETURNED code for linked immutable revision, blocks unrelated reuse, rejects double supersession and changed anchor', async () => {
    const f = fixture(),
      body = definition('branch');
    const q = await f.propose.propose(maker, 'branch', 'first', body);
    await f.actions.record(checker, q.approval_request_id, 'return', {
      action: 'RETURN',
      expectedVersion: 1,
      comment: 'Change name',
    });
    const original = structuredClone(f.d.state.requests.get(q.approval_request_id)!);
    await expect(f.propose.propose(maker, 'branch', 'unrelated', body)).rejects.toMatchObject({
      status: 422,
    });
    await expect(
      f.propose.propose(maker, 'branch', 'changed', {
        ...body,
        code: 'OTHER',
        supersedes_approval_request_id: q.approval_request_id,
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const next = await f.propose.propose(maker, 'branch', 'revision', {
      ...body,
      name: 'Corrected name',
      supersedes_approval_request_id: q.approval_request_id,
    });
    expect(next.organization_id).toBe(q.organization_id);
    expect(f.d.state.requests.get(q.approval_request_id)).toEqual(original);
    await expect(
      f.propose.propose(maker, 'branch', 'third', {
        ...body,
        supersedes_approval_request_id: q.approval_request_id,
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await f.actions.record(checker, next.approval_request_id, 'approve', {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    expect(f.d.state.organizations.get(q.organization_id)!.name).toBe('Corrected name');
  });
  it('fails closed on absent/ambiguous/self/unsupported policy, unknown role, session, permissions and explicit scope denial', async () => {
    for (const mode of [
      'missing',
      'ambiguous',
      'self',
      'condition',
      'role',
      'session',
      'permission',
      'scope',
    ] as const) {
      const f = fixture();
      if (mode === 'missing') f.d.policy = [];
      if (mode === 'ambiguous') f.d.policy.push({ ...f.d.policy[0]!, id: id(99) });
      if (mode === 'self') f.d.steps[0]!.allow_self_approval = true;
      if (mode === 'condition') f.d.policy[0]!.condition_json = { unsupported: true };
      if (mode === 'role') f.d.roleExists = false;
      if (mode === 'session') f.d.identity = false;
      if (mode === 'permission') f.d.permissions = [];
      if (mode === 'scope') f.d.deny = true;
      await expect(
        f.propose.propose(maker, 'branch', 'new', definition('branch')),
      ).rejects.toBeInstanceOf(Error);
      expect(f.d.state.anchors.size).toBe(0);
      expect(f.d.state.requests.size).toBe(0);
      expect(f.d.state.organizations.size).toBe(0);
      expect(f.d.state.claims.size).toBe(0);
    }
  });
  it('checks current permission/scope on replay and retains original idempotency intent', async () => {
    const f = fixture(),
      body = definition('branch');
    const q = await f.propose.propose(maker, 'branch', 'new', body);
    await expect(
      f.propose.propose(maker, 'branch', 'new', { ...body, name: 'Changed' }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    f.d.permissions = [];
    await expect(f.propose.propose(maker, 'branch', 'new', body)).rejects.toMatchObject({
      status: 403,
    });
    f.d.permissions = ['admin.branch.create'];
    f.d.deny = true;
    await expect(f.propose.propose(maker, 'branch', 'new', body)).rejects.toMatchObject({
      status: 403,
    });
    f.d.deny = false;
    f.d.permissions.push('approval.request.read');
    await expect(
      f.read.detail({ ...checker, companyId: id(70) }, q.approval_request_id),
    ).rejects.toMatchObject({ status: 404 });
  });
  it('rechecks active same-company parent and warehouse at admission and final activation', async () => {
    for (const mode of [
      'inactiveBranch',
      'inactiveWarehouse',
      'wrongBranch',
      'wrongWarehouse',
      'deactivatedAfterRequest',
    ] as const) {
      const f = fixture('counter');
      let body = definition('counter');
      if (mode === 'inactiveBranch') f.d.branchActive = false;
      if (mode === 'inactiveWarehouse') f.d.warehouseActive = false;
      if (mode === 'wrongBranch') body = { ...body, branch_id: id(90) };
      if (mode === 'wrongWarehouse') body = { ...body, default_warehouse_id: id(91) };
      if (mode === 'deactivatedAfterRequest') {
        const q = await f.propose.propose(maker, 'counter', 'new', body);
        f.d.warehouseActive = false;
        await expect(
          f.actions.record(checker, q.approval_request_id, 'approve', {
            action: 'APPROVE',
            expectedVersion: 1,
          }),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
        expect(f.d.state.requests.get(q.approval_request_id)!.status).toBe('PENDING');
      } else
        await expect(f.propose.propose(maker, 'counter', 'new', body)).rejects.toBeInstanceOf(
          Error,
        );
      expect(f.d.state.organizations.size).toBe(0);
    }
  });
  it('preserves checker/version/revocation/expiry safeguards and does not invent expiry code release', async () => {
    for (const mode of ['self', 'version', 'role', 'scope', 'expiry'] as const) {
      const f = fixture(),
        q = await f.propose.propose(maker, 'branch', 'new', definition('branch'));
      if (mode === 'role') f.d.role = false;
      if (mode === 'scope') f.d.deny = true;
      if (mode === 'expiry') f.d.now = new Date('2026-11-04');
      await expect(
        f.actions.record(mode === 'self' ? maker : checker, q.approval_request_id, 'approve', {
          action: 'APPROVE',
          expectedVersion: mode === 'version' ? 2 : 1,
        }),
      ).rejects.toBeInstanceOf(Error);
      expect(f.d.state.organizations.size).toBe(0);
      if (mode === 'expiry')
        await expect(
          f.propose.propose(maker, 'branch', 'another', definition('branch')),
        ).rejects.toMatchObject({ status: 422 });
    }
  });
  it.each(['audit', 'outbox', 'receipt', 'commit'] as const)(
    'withholds activation and rolls back the fake transaction on %s failure',
    async (mode) => {
      const f = fixture(),
        q = await f.propose.propose(maker, 'branch', 'new', definition('branch'));
      const before = structuredClone(f.d.state);
      if (mode === 'audit')
        f.appendAudit.mockImplementation(async (_t, a) => {
          if (a.action === 'admin.branch.created') throw new Error('Synthetic audit failure');
          return id(900);
        });
      if (mode === 'outbox')
        f.appendOutbox.mockImplementation(async (_t, a) => {
          if (a.eventType === 'admin.branch.created') throw new Error('Synthetic outbox failure');
          return id(901);
        });
      if (mode === 'receipt')
        f.complete.mockRejectedValueOnce(new Error('Synthetic receipt failure'));
      if (mode === 'commit') f.d.failCommit = true;
      await expect(
        f.actions.record(checker, q.approval_request_id, 'approve', {
          action: 'APPROVE',
          expectedVersion: 1,
        }),
      ).rejects.toBeInstanceOf(Error);
      expect(f.d.state).toEqual(before);
    },
  );
  it('strictly bounds canonical input and rejects active/actor/company/policy overrides and mismatched parent definitions', () => {
    for (const kind of ['branch', 'warehouse', 'counter'] as const) {
      const schema = organizationCreationRequestSchema(kind),
        body = definition(kind);
      expect(schema.safeParse(body).success).toBe(true);
      for (const key of [
        'active',
        'company_id',
        'created_by',
        'approval_status',
        'policy_id',
        'effective_from',
      ])
        expect(schema.safeParse({ ...body, [key]: id(90) }).success).toBe(false);
      expect(schema.safeParse({ ...body, code: 'x'.repeat(33) }).success).toBe(false);
    }
    const schema = organizationCreationRequestSchema('branch'),
      body = definition('branch');
    expect(schema.safeParse({ ...body, address_json: ['not-object'] }).success).toBe(false);
    expect(schema.safeParse({ ...body, address_json: { huge: 'x'.repeat(8193) } }).success).toBe(
      false,
    );
    expect(
      schema.safeParse({
        ...body,
        address_json: { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } },
      }).success,
    ).toBe(false);
    expect(schema.safeParse({ ...body, address_json: { bad: '\0' } }).success).toBe(false);
    expect(schema.safeParse({ ...body, address_json: { ['\0']: true } }).success).toBe(false);
  });
});
