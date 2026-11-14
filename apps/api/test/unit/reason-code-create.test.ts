import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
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
import {
  AccessPolicyService,
  type EffectiveScope,
} from '../../src/modules/identity-access/access-policy.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import {
  ReasonCodeWriterService,
  reasonCreateSchema,
  type ReasonCreated,
} from '../../src/modules/reason-codes/reason-code-writer.service.js';
import { AppError } from '../../src/common/contracts.js';
const id = (n: number) => `ea000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 1,
  requestId: id(4),
};
const body = {
  module: 'SYNTHETIC_MODULE',
  code: 'SYNTHETIC_CODE',
  name: 'Synthetic reason',
  requires_note: true,
  requires_attachment: false,
};
class FakeDriver implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  session = true;
  permission = true;
  visible = true;
  policy = false;
  duplicate = false;
  failCommit = false;
  scopes: EffectiveScope[] = [
    {
      source: 'USER',
      source_id: actor.userId,
      scope_type: 'COMPANY',
      scope_id: actor.companyId,
      effect: 'ALLOW',
    },
  ];
  state = {
    records: [] as ReasonCreated[],
    audit: [] as unknown[],
    outbox: [] as unknown[],
    claims: new Map<string, { hash: string; receipt?: ReasonCreated }>(),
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
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(q);
    let rows: unknown[] = [];
    if (q.sql.includes('FROM user_sessions s'))
      rows = this.session ? [{ id: actor.sessionId }] : [];
    else if (q.sql.includes('bool_or'))
      rows = this.permission
        ? [{ code: 'admin.reason_code.create', has_allow: true, has_deny: false }]
        : [];
    else if (q.sql.includes("SELECT 'USER'::text")) rows = this.scopes;
    else if (q.sql.includes('FROM approval_policies p')) rows = this.policy ? [{ id: id(5) }] : [];
    else if (q.sql.startsWith('INSERT INTO reason_codes')) {
      if (this.duplicate)
        throw Object.assign(new Error('private conflicting row'), {
          code: '23505',
          constraint: 'reason_codes_code_uq',
        });
      const record = {
        id: String(q.parameters[0]),
        module: String(q.parameters[2]),
        code: String(q.parameters[3]),
        version_no: 1 as const,
      };
      this.state.records.push(record);
      rows = [record];
    } else if (q.sql.includes('SELECT id FROM reason_codes'))
      rows = this.visible ? this.state.records.map((r) => ({ id: r.id })) : [];
    else throw new Error('Unexpected synthetic statement');
    return { rows: rows as R[] };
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
      createIntrospector: (p) => new PostgresIntrospector(p),
    },
  });
  databases.push(db);
  const audit = new AuditService(),
    outbox = new OutboxService(),
    idem = new IdempotencyService();
  const appendAudit = vi.spyOn(audit, 'append').mockImplementation(async (_t, v) => {
    d.state.audit.push(v);
    return id(90);
  });
  const appendOutbox = vi.spyOn(outbox, 'append').mockImplementation(async (_t, v) => {
    d.state.outbox.push(v);
    return id(91);
  });
  const claim = vi.spyOn(idem, 'claim').mockImplementation(async (_t, command) => {
    const old = d.state.claims.get(command.key);
    if (old && old.hash !== command.requestHash)
      throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Intent differs');
    if (old?.receipt)
      return {
        id: id(92),
        replay: true as const,
        responseJson: old.receipt,
        resourceType: 'reason_code',
        resourceId: old.receipt.id,
      };
    d.state.claims.set(command.key, { hash: command.requestHash });
    return { id: id(92), replay: false as const };
  });
  const complete = vi.spyOn(idem, 'complete').mockImplementation(async (_t, command) => {
    const entry = [...d.state.claims.values()].find((v) => !v.receipt)!;
    entry.receipt = command.responseJson as ReasonCreated;
  });
  return {
    d,
    service: new ReasonCodeWriterService(db, new AccessPolicyService(db), audit, outbox, idem),
    claim,
    complete,
    appendAudit,
    appendOutbox,
  };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
  vi.restoreAllMocks();
});
describe('PRD-ADM-001/007 new reason creation (synthetic transaction model)', () => {
  it('requires explicit requirements and canonical new fields, rejects status/scope/schedule/version/identity overrides', () => {
    expect(reasonCreateSchema.parse({ ...body, name: '  Synthetic reason  ' })).toEqual(body);
    for (const input of [
      { ...body, name: 'bad\0name' },
      { ...body, requires_note: undefined },
      { ...body, requires_attachment: 'false' },
      { ...body, company_id: id(8) },
      { ...body, active: false },
      { ...body, effective_from: '2027-01-01' },
      { ...body, expected_version: 1 },
      { ...body, id: id(8) },
    ])
      expect(reasonCreateSchema.safeParse(input).success).toBe(false);
  });
  it('creates one new definition and metadata-only evidence with version 1 and the committed original receipt, without updating existing rules', async () => {
    const { d, service, complete } = fixture();
    const result = await service.create(actor, 'intent', body);
    expect(result).toMatchObject({ module: body.module, code: body.code, version_no: 1 });
    expect(d.state.records).toEqual([result]);
    expect(d.state.audit).toHaveLength(1);
    expect(d.state.outbox).toHaveLength(1);
    expect(JSON.stringify(d.state.audit)).not.toContain(body.name);
    expect(JSON.stringify(d.state.outbox)).not.toContain('requires_note');
    expect(complete).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ responseCode: 201, resourceId: result.id }),
    );
    const insert = d.queries.find((q) => q.sql.startsWith('INSERT INTO reason_codes'))!;
    expect(insert.parameters).toEqual([
      result.id,
      actor.companyId,
      body.module,
      body.code,
      body.name,
      true,
      false,
      actor.userId,
      actor.userId,
    ]);
    expect(insert.sql).not.toMatch(/\b(?:active|version_no),/);
    expect(d.queries.some((q) => /^\s*(?:UPDATE|DELETE)\b/.test(q.sql))).toBe(false);
    expect(d.queries[0]!.sql).toContain('FOR UPDATE OF s,u');
  });
  it('checks current session/permission/company DENY or branch-only scope before claiming an intent', async () => {
    for (const mode of ['session', 'permission', 'scope', 'deny'] as const) {
      const { d, service, claim } = fixture();
      if (mode === 'session') d.session = false;
      if (mode === 'permission') d.permission = false;
      if (mode === 'scope') d.scopes = [{ ...d.scopes[0]!, scope_type: 'BRANCH', scope_id: id(8) }];
      if (mode === 'deny')
        d.scopes.push({ ...d.scopes[0]!, effect: 'DENY', scope_id: actor.companyId.toUpperCase() });
      await expect(service.create(actor, 'intent', body)).rejects.toMatchObject({
        status: mode === 'session' ? 401 : 403,
      });
      expect(claim).not.toHaveBeenCalled();
      expect(d.state.records).toEqual([]);
    }
  });
  it('replays the original receipt despite a later policy, rejects changed intent and still requires current authority/visibility', async () => {
    const { d, service } = fixture();
    const original = await service.create(actor, 'intent', body);
    d.policy = true;
    expect(await service.create(actor, 'intent', { ...body, name: ' Synthetic reason ' })).toEqual(
      original,
    );
    expect(d.state.records).toHaveLength(1);
    await expect(
      service.create(actor, 'intent', { ...body, requires_note: false }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    d.permission = false;
    await expect(service.create(actor, 'intent', body)).rejects.toMatchObject({ status: 403 });
    d.permission = true;
    d.visible = false;
    await expect(service.create(actor, 'intent', body)).rejects.toMatchObject({ status: 404 });
  });
  it('holds every applicable policy without interpreting it away or writing a proposal, and reports duplicate module/code safely', async () => {
    const first = fixture();
    first.d.policy = true;
    await expect(first.service.create(actor, 'intent', body)).rejects.toMatchObject({
      status: 409,
      ruleCode: 'APPROVAL_REQUIRED',
    });
    expect(first.d.state.records).toEqual([]);
    expect(first.d.state.claims.size).toBe(0);
    expect(first.d.queries.some((q) => q.sql.startsWith('INSERT'))).toBe(false);
    const second = fixture();
    second.d.duplicate = true;
    await expect(second.service.create(actor, 'intent', body)).rejects.toMatchObject({
      status: 409,
      message: 'Reason code is unavailable',
    });
    expect(second.d.state.audit).toEqual([]);
  });
  it('withholds results and rolls back the model on audit/outbox/receipt/commit failures', async () => {
    for (const mode of ['audit', 'outbox', 'receipt', 'commit'] as const) {
      const f = fixture();
      if (mode === 'audit') f.appendAudit.mockRejectedValueOnce(new Error('synthetic failure'));
      if (mode === 'outbox') f.appendOutbox.mockRejectedValueOnce(new Error('synthetic failure'));
      if (mode === 'receipt') f.complete.mockRejectedValueOnce(new Error('synthetic failure'));
      if (mode === 'commit') f.d.failCommit = true;
      await expect(f.service.create(actor, 'intent', body)).rejects.toThrow();
      expect(f.d.state.records).toEqual([]);
      expect(f.d.state.audit).toEqual([]);
      expect(f.d.state.outbox).toEqual([]);
      expect(f.d.state.claims.size).toBe(0);
    }
  });
  it('defines creation metadata without assigning authority or altering frozen master schema', async () => {
    const source = (
      await readFile(
        new URL(
          '../../../../packages/database/migrations/000052_reason_code_create_permission.sql',
          import.meta.url,
        ),
        'utf8',
      )
    ).replace(/--[^\r\n]*/g, '');
    expect(source).toContain("'admin.reason_code.create'");
    expect(source).toContain('ON CONFLICT (code) DO NOTHING');
    expect(source).not.toMatch(
      /\b(?:GRANT|REVOKE|UPDATE|DELETE|ALTER|CREATE TABLE|role_permissions|user_roles|user_scopes)\b/i,
    );
  });
});
