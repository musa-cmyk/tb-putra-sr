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
import { OrganizationDeactivationService } from '../../src/modules/organization-context/organization-deactivation.service.js';
import { OrganizationDeactivationAdapter } from '../../src/modules/organization-context/organization-deactivation.adapter.js';
import {
  OrganizationDependenciesService,
  deactivationUnknown,
} from '../../src/modules/organization-context/organization-dependencies.service.js';
import { deactivationRequestSchema } from '../../src/modules/organization-context/organization-deactivation.js';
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
const target = (kind: OrganizationKind) =>
  kind === 'branch' ? branchId : kind === 'warehouse' ? warehouseId : id(32);
const body = { comment: 'Synthetic authorized closure' };
type Row = Record<string, unknown>;
// Scripted query boundary only: known INSERT metadata is projected into fixture state.
// No SQL engine, database, isolation/constraint implementation or native I/O is used.
class FakeDriver implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  now = new Date('2026-11-02T20:00:00Z');
  permissions = [
    'admin.branch.deactivate',
    'admin.warehouse.deactivate',
    'admin.counter.deactivate',
    'approval.request.read',
    'approval.action.create',
  ];
  branchActive = true;
  warehouseActive = true;
  obligationsVerified = true;
  obligationsActive = false;
  known = {
    hierarchy: false,
    configuration: false,
    approvals: false,
    sessions: false,
    documents: false,
    stock: false,
    stock_unknown: false,
    document_unknown: false,
    virtual_unknown: false,
  };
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
      action_code: 'admin.branch.deactivate',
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
    if (s.includes('WITH locations AS')) rows = [this.known];
    else if (s.includes('pg_advisory_xact_lock')) rows = [];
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
    else if (s.includes('SELECT id,code,name,version_no,active,')) {
      const r = this.state.organizations.get(String(p[1]));
      if (r && r.company_id === p[0])
        rows = [
          {
            id: r.id,
            code: r.code,
            name: r.name,
            version_no: r.version_no,
            active: r.active,
            branch_id: r.branch_id,
            default_warehouse_id: r.default_warehouse_id,
            public_enabled: r.public_enabled,
          },
        ];
    } else if (s.includes('FOR UPDATE') && s.includes('SELECT id FROM "')) rows = [{ id: p[1] }];
    else if (s.includes('FROM branches') && !s.includes('SELECT EXISTS')) {
      if (p[0] === maker.companyId && p[1] === branchId) rows = [{ id: branchId }];
    } else if (s.includes('FROM warehouses') && !s.includes('SELECT EXISTS')) {
      if (p[0] === maker.companyId && p.includes(warehouseId))
        rows = [{ id: warehouseId, branch_id: branchId }];
    } else if (s.includes('FROM counters') && !s.includes('SELECT EXISTS')) {
      if (p[0] === maker.companyId && p[1] === id(32)) rows = [{ branch_id: branchId }];
    } else if (s.startsWith('UPDATE "')) {
      const r = this.state.organizations.get(String(p[2]));
      if (r && r.company_id === p[1] && r.version_no === p[3] && r.active === true) {
        r.active = false;
        r.version_no = Number(r.version_no) + 1;
        rows = [{ id: r.id, version_no: r.version_no, active: r.active }];
      }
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
    else if (/UPDATE approval_requests/.test(s)) {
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
  d.policy[0]!.action_code = `admin.${kind}.deactivate`;
  d.policy[0]!.scope_type = kind.toUpperCase();
  d.policy[0]!.scope_id = target(kind);
  d.state.organizations.set(target(kind), {
    id: target(kind),
    company_id: maker.companyId,
    kind,
    code: 'EXISTING',
    name: 'Synthetic location',
    version_no: 1,
    active: true,
    branch_id: kind === 'branch' ? null : branchId,
    default_warehouse_id: kind === 'counter' ? warehouseId : null,
    public_enabled: kind === 'branch' ? false : null,
  });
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
  const dependencies = new OrganizationDependenciesService();
  // Explicit synthetic complete-obligation provider; production binding is deliberately UNKNOWN.
  const dependencyCheck = vi.spyOn(dependencies, 'assertClear').mockImplementation(async () => {
    if (!d.obligationsVerified) throw deactivationUnknown();
    if (d.obligationsActive)
      throw new AppError(409, 'STATE_CONFLICT', 'Synthetic dependency appeared', false, [
        {
          field: 'dependencies',
          code: 'ACTIVE_DEPENDENCIES',
          message: 'Synthetic active dependency',
        },
      ]);
  });
  const adapter = new OrganizationDeactivationAdapter(kind, registry, access, dependencies);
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
    dependencies,
    dependencyCheck,
    propose: new OrganizationDeactivationService(db, access, idem, requests, registry),
    actions: new ApprovalActionService(db, registry, access, idem, audit, outbox),
    read: new ApprovalReadService(db, registry, access),
  };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
  vi.restoreAllMocks();
});

describe('PRD-ADM-007 BR-02.04 deactivation via canonical F0-B; complete obligations are SYNTHETIC ONLY', () => {
  it.each(['branch', 'warehouse', 'counter'] as const)(
    'queues %s, rechecks at final approval, changes only active/version and replays current-authority receipts',
    async (kind) => {
      const f = fixture(kind),
        original = structuredClone(f.d.state.organizations.get(target(kind))!);
      const q = await f.propose.propose(maker, kind, target(kind), 'new', 1, body);
      expect(f.d.state.organizations.get(target(kind))).toEqual(original);
      const review = await f.read.detail(checker, q.approval_request_id);
      expect(review.data.current_subject).toMatchObject({ active: true, version_no: 1 });
      const r = await f.actions.record(checker, q.approval_request_id, 'approve', {
        action: 'APPROVE',
        expectedVersion: 1,
      });
      expect(r.approval.status).toBe('APPROVED');
      expect(f.d.state.organizations.get(target(kind))).toEqual({
        ...original,
        active: false,
        version_no: 2,
      });
      expect(f.dependencyCheck.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(
        f.d.queries.some(
          (q) =>
            q.sql.includes('FOR UPDATE') &&
            q.sql.includes(
              `"${kind === 'branch' ? 'branches' : kind === 'warehouse' ? 'warehouses' : 'counters'}"`,
            ),
        ),
      ).toBe(true);
      expect(await f.propose.propose(maker, kind, target(kind), 'new', 1, body)).toEqual(q);
      expect(
        await f.actions.record(checker, q.approval_request_id, 'approve', {
          action: 'APPROVE',
          expectedVersion: 1,
        }),
      ).toEqual(r);
      expect(f.d.state.audit).toContainEqual(
        expect.objectContaining({ action: `admin.${kind}.deactivated` }),
      );
      expect(f.d.state.outbox).toContainEqual(
        expect.objectContaining({ eventType: `admin.${kind}.deactivated` }),
      );
      expect(
        f.d.queries.some((q) =>
          /DELETE|UPDATE user_scopes|UPDATE user_sessions|UPDATE stock_balances/.test(q.sql),
        ),
      ).toBe(false);
      const history = await f.read.detail(checker, q.approval_request_id);
      expect(history.data.current_subject).toMatchObject({ active: false, version_no: 2 });
    },
  );
  it('withholds admission for UNKNOWN or active obligations and never stores an approval success', async () => {
    for (const state of ['unknown', 'active'] as const) {
      const f = fixture();
      if (state === 'unknown') f.d.obligationsVerified = false;
      else f.d.obligationsActive = true;
      await expect(
        f.propose.propose(maker, 'branch', branchId, 'new', 1, body),
      ).rejects.toMatchObject({ status: state === 'unknown' ? 503 : 409 });
      expect(f.d.state.requests.size).toBe(0);
      expect(f.d.state.claims.size).toBe(0);
      expect(f.d.state.audit).toHaveLength(0);
      expect(f.d.state.organizations.get(branchId)!.active).toBe(true);
    }
  });
  it('rechecks obligations that appear or become unknown after admission, with no action/master success', async () => {
    for (const state of ['unknown', 'active'] as const) {
      const f = fixture(),
        q = await f.propose.propose(maker, 'branch', branchId, 'new', 1, body);
      if (state === 'unknown') f.d.obligationsVerified = false;
      else f.d.obligationsActive = true;
      await expect(
        f.actions.record(checker, q.approval_request_id, 'approve', {
          action: 'APPROVE',
          expectedVersion: 1,
        }),
      ).rejects.toMatchObject({ status: state === 'unknown' ? 503 : 409 });
      expect(f.d.state.organizations.get(branchId)!.active).toBe(true);
      expect(f.d.state.requests.get(q.approval_request_id)!.status).toBe('PENDING');
      expect(f.d.state.actions).toHaveLength(0);
    }
  });
  it('retains OCC and current identity/permission/scope/independent role/version/expiry and policy guards', async () => {
    for (const state of [
      'session',
      'permission',
      'scope',
      'version',
      'published',
      'inactive',
      'policy',
      'selfPolicy',
    ] as const) {
      const f = fixture();
      if (state === 'session') f.d.identity = false;
      if (state === 'permission') f.d.permissions = [];
      if (state === 'scope') f.d.deny = true;
      if (state === 'published') f.d.state.organizations.get(branchId)!.public_enabled = true;
      if (state === 'inactive') f.d.state.organizations.get(branchId)!.active = false;
      if (state === 'policy') f.d.policy = [];
      if (state === 'selfPolicy') f.d.steps[0]!.allow_self_approval = true;
      await expect(
        f.propose.propose(maker, 'branch', branchId, 'new', state === 'version' ? 2 : 1, body),
      ).rejects.toBeInstanceOf(Error);
      expect(f.d.state.requests.size).toBe(0);
    }
    for (const state of ['version', 'scope', 'role', 'self', 'expiry'] as const) {
      const f = fixture(),
        q = await f.propose.propose(maker, 'branch', branchId, 'new', 1, body);
      if (state === 'version') f.d.state.organizations.get(branchId)!.version_no = 2;
      if (state === 'scope') f.d.deny = true;
      if (state === 'role') f.d.role = false;
      if (state === 'expiry') f.d.now = new Date('2026-11-04');
      await expect(
        f.actions.record(state === 'self' ? maker : checker, q.approval_request_id, 'approve', {
          action: 'APPROVE',
          expectedVersion: 1,
        }),
      ).rejects.toBeInstanceOf(Error);
      expect(f.d.state.organizations.get(branchId)!.active).toBe(true);
      expect(f.d.state.actions).toHaveLength(0);
    }
  });
  it('does not deactivate on reject/return/cancel and preserves immutable proposal history on linked resubmission', async () => {
    for (const action of ['REJECT', 'RETURN', 'CANCEL'] as const) {
      const f = fixture(),
        q = await f.propose.propose(maker, 'branch', branchId, 'new', 1, body);
      const original = structuredClone(f.d.state.requests.get(q.approval_request_id)!);
      await f.actions.record(checker, q.approval_request_id, 'stop', {
        action,
        expectedVersion: 1,
        comment: 'Synthetic reason',
      });
      expect(f.d.state.organizations.get(branchId)!.active).toBe(true);
      if (action === 'RETURN') {
        const next = await f.propose.propose(maker, 'branch', branchId, 'revision', 1, {
          comment: 'Synthetic revision',
          supersedes_approval_request_id: q.approval_request_id,
        });
        expect(next.organization_id).toBe(branchId);
        expect(f.d.state.requests.get(q.approval_request_id)!.proposed_payload_json).toEqual(
          original.proposed_payload_json,
        );
      }
    }
  });
  it('keeps replay authority fresh and rejects changed payload/idempotency intent or a hidden tenant', async () => {
    const f = fixture();
    await f.propose.propose(maker, 'branch', branchId, 'new', 1, body);
    await expect(
      f.propose.propose(maker, 'branch', branchId, 'new', 1, { comment: 'Different' }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    f.d.permissions = [];
    await expect(
      f.propose.propose(maker, 'branch', branchId, 'new', 1, body),
    ).rejects.toMatchObject({ status: 403 });
    f.d.permissions = ['admin.branch.deactivate'];
    await expect(
      f.propose.propose({ ...maker, companyId: id(90) }, 'branch', branchId, 'new', 1, body),
    ).rejects.toBeInstanceOf(Error);
  });
  it.each(['audit', 'outbox', 'receipt', 'commit'] as const)(
    'withholds data and restores the modeled transaction on %s failure',
    async (state) => {
      const f = fixture(),
        q = await f.propose.propose(maker, 'branch', branchId, 'new', 1, body);
      const before = structuredClone(f.d.state);
      if (state === 'audit')
        f.appendAudit.mockImplementation(async (_t, a) => {
          if (a.action === 'admin.branch.deactivated') throw new Error('Synthetic audit failure');
          return id(900);
        });
      if (state === 'outbox')
        f.appendOutbox.mockImplementation(async (_t, a) => {
          if (a.eventType === 'admin.branch.deactivated')
            throw new Error('Synthetic outbox failure');
          return id(901);
        });
      if (state === 'receipt')
        f.complete.mockRejectedValueOnce(new Error('Synthetic receipt failure'));
      if (state === 'commit') f.d.failCommit = true;
      await expect(
        f.actions.record(checker, q.approval_request_id, 'approve', {
          action: 'APPROVE',
          expectedVersion: 1,
        }),
      ).rejects.toBeInstanceOf(Error);
      expect(f.d.state).toEqual(before);
    },
  );
  it('production dependency reader never treats empty partial checks as complete and safely handles mismatch/missing schema', async () => {
    for (const field of [
      'none',
      'hierarchy',
      'configuration',
      'approvals',
      'sessions',
      'documents',
      'stock',
      'stock_unknown',
      'missingSchema',
    ] as const) {
      const f = fixture();
      if (field !== 'none' && field !== 'missingSchema') f.d.known[field] = true;
      if (field === 'missingSchema')
        vi.spyOn(f.d, 'executeQuery').mockRejectedValueOnce(
          Object.assign(new Error('synthetic missing table'), { code: '42P01' }),
        );
      const dependency = new OrganizationDependenciesService();
      await expect(
        f.db
          .transaction()
          .execute((trx) => dependency.assertClear(trx, maker.companyId, 'branch', branchId)),
      ).rejects.toMatchObject({
        status: ['none', 'stock_unknown', 'missingSchema'].includes(field) ? 503 : 409,
      });
      expect(f.d.state.organizations.get(branchId)!.active).toBe(true);
      if (field !== 'missingSchema') {
        const query = f.d.queries.find((q) => q.sql.includes('WITH locations AS'))!;
        expect(query.sql).toContain('sum(e.qty_delta_base)');
        expect(query.sql).toContain('GROUP BY e.sku_id,e.stock_location_id');
        expect(query.sql).toContain("a.status IN ('PENDING','IN_REVIEW')");
        expect(query.sql).toContain('FULL JOIN balances');
        expect(query.parameters).toContain(maker.companyId);
        expect(query.parameters).toContain(branchId);
      }
    }
  });
  it('rejects client completeness/active/role/scope overrides and mismatched body/header versions', async () => {
    for (const field of [
      'active',
      'dependencies_complete',
      'balance',
      'approval_status',
      'company_id',
      'actor',
      'scope',
    ])
      expect(deactivationRequestSchema.safeParse({ ...body, [field]: false }).success).toBe(false);
    const f = fixture();
    await expect(
      f.propose.propose(maker, 'branch', branchId, 'new', 1, { ...body, expected_version: 2 }),
    ).rejects.toMatchObject({ status: 422 });
    expect(f.d.queries).toHaveLength(0);
  });
});
