import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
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
import type { DatabaseSchema, JsonValue } from '@tbpsr/database';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { PaymentMethodNameService } from '../../src/modules/payments/payment-method-name.service.js';
import { PaymentMethodNameController } from '../../src/modules/payments/payment-method-name.controller.js';
const id = (n: number) => `de000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 1,
  requestId: 'synthetic-name-correction',
};
const target = id(4),
  context = { selected_branch_id: id(5), selected_warehouse_id: id(6), selected_counter_id: id(7) };
const body = {
  name: '  Tunai   toko ',
  comment: 'Koreksi salah ketik',
  meaning_unchanged: true,
  expected_version: 7,
};
interface Journal {
  id: string;
  company_id: string;
  scope: string;
  key_value: string;
  request_hash: string;
  resource_type: string | null;
  resource_id: string | null;
  response_code: number | null;
  response_json: JsonValue | null;
  expires_at: Date;
}
class Boundary implements Driver, DatabaseConnection {
  state = {
    row: {
      id: target,
      company_id: actor.companyId,
      name: 'Tunia toko',
      code: 'CASH',
      method_type: 'CASH',
      requires_reference: false,
      creates_receivable: false,
      creates_deposit: false,
      settlement_account_code: null,
      active: true,
      version_no: 7,
    },
    keys: [] as Journal[],
    audit: [] as unknown[],
    outbox: [] as unknown[],
  };
  pending: typeof this.state | null = null;
  queries: CompiledQuery[] = [];
  events: string[] = [];
  session = true;
  hidden = false;
  policy = false;
  open = false;
  fail: 'audit' | 'outbox' | 'commit' | 'schema' | 'serialization' | null = null;
  async init() {}
  async acquireConnection() {
    return this;
  }
  async releaseConnection() {}
  async destroy() {}
  async beginTransaction() {
    this.pending = structuredClone(this.state);
    this.events.push('BEGIN');
  }
  async commitTransaction() {
    if (this.fail === 'commit') throw Error('synthetic commit failure');
    if (this.fail === 'serialization')
      throw Object.assign(Error('synthetic serialization'), { code: '40001' });
    this.state = this.pending!;
    this.pending = null;
    this.events.push('COMMIT');
  }
  async rollbackTransaction() {
    this.pending = null;
    this.events.push('ROLLBACK');
  }
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(q);
    const p = q.parameters,
      tx = this.pending!;
    let rows: unknown[] = [];
    if (q.sql.includes('FROM user_sessions')) rows = this.session ? [context] : [];
    else if (q.sql.includes('FROM payment_methods m')) {
      if (this.fail === 'schema') throw Object.assign(Error('synthetic schema'), { code: '42P01' });
      rows = this.hidden ? [] : [structuredClone(tx.row)];
    } else if (q.sql.includes('pg_advisory_xact_lock')) rows = [];
    else if (q.sql.includes('FROM idempotency_keys'))
      rows = tx.keys.filter(
        (x) => x.company_id === p[0] && x.scope === p[1] && x.key_value === p[2],
      );
    else if (q.sql.includes('INSERT INTO idempotency_keys'))
      tx.keys.push({
        id: String(p[0]),
        company_id: String(p[1]),
        scope: String(p[2]),
        key_value: String(p[3]),
        request_hash: String(p[4]),
        resource_type: null,
        resource_id: null,
        response_code: null,
        response_json: null,
        expires_at: new Date(Date.now() + 86400000),
      });
    else if (q.sql.includes('UPDATE idempotency_keys SET'))
      Object.assign(
        tx.keys.find((x) => x.id === p[5])!,
        {
          response_code: p[0],
          response_json: JSON.parse(String(p[1])),
          resource_type: p[2],
          resource_id: p[3],
        },
      );
    else if (q.sql.includes('FROM approval_requests')) rows = this.open ? [{ id: id(40) }] : [];
    else if (q.sql.includes('FROM approval_policies p')) rows = this.policy ? [{ id: id(20) }] : [];
    else if (q.sql.startsWith('UPDATE payment_methods')) {
      expect(p[2]).toBe(actor.companyId);
      expect(p[3]).toBe(target);
      expect(p[4]).toBe(tx.row.version_no);
      tx.row.name = String(p[0]);
      tx.row.version_no++;
      rows = [{ id: target, name: tx.row.name, version_no: tx.row.version_no }];
    } else throw Error('Unexpected synthetic SQL ' + q.sql);
    return { rows: rows as R[] };
  }
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw Error('No streaming');
  }
}
const databases: Kysely<DatabaseSchema>[] = [];
function setup() {
  const io = new Boundary(),
    db = new Kysely<DatabaseSchema>({
      dialect: {
        createDriver: () => io,
        createAdapter: () => new PostgresAdapter(),
        createQueryCompiler: () => new PostgresQueryCompiler(),
        createIntrospector: (d) => new PostgresIntrospector(d),
      },
    });
  databases.push(db);
  const access = new AccessPolicyService(db),
    audit = new AuditService(),
    outbox = new OutboxService();
  const scope = {
    source: 'USER' as const,
    source_id: actor.userId,
    scope_type: 'COMPANY' as const,
    scope_id: actor.companyId,
    effect: 'ALLOW' as const,
  };
  vi.spyOn(access, 'hasPermission').mockResolvedValue(true);
  vi.spyOn(access, 'scopes').mockResolvedValue([scope]);
  vi.spyOn(audit, 'append').mockImplementation(async (_t, v) => {
    io.pending!.audit.push(v);
    if (io.fail === 'audit') throw Error('synthetic audit');
    return id(50);
  });
  vi.spyOn(outbox, 'append').mockImplementation(async (_t, v) => {
    io.pending!.outbox.push(v);
    if (io.fail === 'outbox') throw Error('synthetic outbox');
    return id(51);
  });
  const service = new PaymentMethodNameService(db, access, audit, outbox, new IdempotencyService());
  return {
    io,
    access,
    scope,
    audit,
    service,
    run: (b: unknown = body, key = 'original-intent', expected = 7) =>
      service.update(actor, target, key, expected, b),
  };
}
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
});
describe('Name-only correction: scripted driver, no real PostgreSQL', () => {
  it('normalizes label and commits only name/version + audit/outbox/receipt, preserving behavior', async () => {
    const f = setup(),
      original = structuredClone(f.io.state.row);
    const result = await f.run();
    expect(result).toEqual({ id: target, name: 'Tunai toko', version_no: 8 });
    expect(f.io.state.row).toEqual({ ...original, name: 'Tunai toko', version_no: 8 });
    expect(f.io.events).toEqual(['BEGIN', 'COMMIT']);
    expect(f.io.state.audit).toHaveLength(1);
    expect(f.io.state.outbox).toHaveLength(1);
    expect(f.audit.append).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        after: expect.objectContaining({ changed_fields: ['name'], meaning_unchanged: true }),
      }),
    );
    expect(f.access.hasPermission).toHaveBeenCalledWith(
      actor,
      'master.payment_method.update',
      expect.anything(),
    );
    const q = f.io.queries.find((q) => q.sql.startsWith('UPDATE payment_methods'))!;
    expect(q.sql).toContain('SET name=');
    expect(q.sql).not.toMatch(/SET (?:code|method_type|active|settlement_account_code)/);
  });
  it('replays original committed receipt once, despite newer version or newly configured policy', async () => {
    const f = setup();
    const result = await f.run();
    f.io.policy = true;
    expect(await f.run()).toEqual(result);
    expect(f.io.state.row.version_no).toBe(8);
    expect(f.io.state.audit).toHaveLength(1);
  });
  it('rejects changed payload under the same idempotency key', async () => {
    const f = setup();
    await f.run();
    await expect(f.run({ ...body, comment: 'Different intent' })).rejects.toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
    });
    expect(f.io.state.row.version_no).toBe(8);
  });
  for (const forbidden of [
    'code',
    'method_type',
    'settlement_account_code',
    'active',
    'requires_reference',
    'creates_receivable',
    'creates_deposit',
    'company_id',
  ])
    it('rejects extra editable field ' + forbidden + ' before opening a transaction', async () => {
      const f = setup();
      await expect(f.run({ ...body, [forbidden]: 'forbidden' })).rejects.toThrow();
      expect(f.io.events).toEqual([]);
    });
  for (const patch of [
    { name: ' ' },
    { name: 'x'.repeat(97) },
    { comment: '' },
    { meaning_unchanged: false },
    { meaning_unchanged: undefined },
    { expected_version: 8 },
  ])
    it('rejects invalid or unconfirmed correction ' + JSON.stringify(patch), async () => {
      const f = setup();
      await expect(f.run({ ...body, ...patch })).rejects.toThrow();
      expect(f.io.events).toEqual([]);
    });
  it('holds effective company approval candidates without guessing conditions or an approver', async () => {
    const f = setup();
    f.io.policy = true;
    await expect(f.run()).rejects.toMatchObject({
      status: 409,
      fieldErrors: [{ code: 'APPROVAL_REQUIRED' }],
    });
    expect(f.io.state.row.version_no).toBe(7);
    expect(f.io.state.keys).toHaveLength(0);
    const q = f.io.queries.find((q) => q.sql.includes('FROM approval_policies'))!;
    expect(q.sql).toContain("p.module='master.payment_method'");
    expect(q.sql).toContain("p.scope_type='COMPANY'");
    expect(q.sql).toContain('effective_from<=now()');
  });
  it('holds an open proposal even after its policy is deactivated', async () => {
    const f = setup();
    f.io.open = true;
    await expect(f.run()).rejects.toMatchObject({
      status: 409,
      fieldErrors: [{ code: 'APPROVAL_REQUIRED' }],
    });
    expect(f.io.state.row.version_no).toBe(7);
  });
  it('rejects stale OCC without writing a correction', async () => {
    const f = setup();
    f.io.state.row.version_no = 9;
    await expect(f.run()).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(f.io.state.row.version_no).toBe(9);
  });
  for (const failure of ['session', 'permission', 'scope', 'hidden'] as const)
    it('withholds mutation for ' + failure, async () => {
      const f = setup();
      if (failure === 'session') f.io.session = false;
      if (failure === 'permission') vi.mocked(f.access.hasPermission).mockResolvedValue(false);
      if (failure === 'scope')
        vi.mocked(f.access.scopes).mockResolvedValue([{ ...f.scope, effect: 'DENY' }]);
      if (failure === 'hidden') f.io.hidden = true;
      await expect(f.run()).rejects.toMatchObject({
        status: failure === 'session' ? 401 : failure === 'hidden' ? 404 : 403,
      });
      expect(f.io.state.row.version_no).toBe(7);
      expect(f.io.state.audit).toHaveLength(0);
    });
  it('requires current authority before exposing an old idempotent receipt', async () => {
    const f = setup();
    await f.run();
    vi.mocked(f.access.hasPermission).mockResolvedValue(false);
    await expect(f.run()).rejects.toMatchObject({ status: 403 });
  });
  it('rolls back on final permission revoke or context/scope change', async () => {
    const f = setup();
    vi.mocked(f.access.hasPermission).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(f.run()).rejects.toMatchObject({ status: 403 });
    expect(f.io.state.row.version_no).toBe(7);
    vi.mocked(f.access.hasPermission).mockResolvedValue(true);
    vi.mocked(f.access.scopes)
      .mockResolvedValueOnce([f.scope])
      .mockResolvedValueOnce([{ ...f.scope, source_id: id(30) }]);
    await expect(f.run()).rejects.toMatchObject({ status: 409 });
    expect(f.io.state.row.version_no).toBe(7);
  });
  for (const fail of ['audit', 'outbox', 'commit', 'serialization'] as const)
    it('withholds and rolls back on ' + fail + ' failure without internal retry', async () => {
      const f = setup();
      f.io.fail = fail;
      await expect(f.run()).rejects.toThrow();
      expect(f.io.events).toEqual(['BEGIN', 'ROLLBACK']);
      expect(f.io.state.row.version_no).toBe(7);
      expect(f.io.state.keys).toHaveLength(0);
    });
  it('reports absent schema as unavailable rather than successful no-op', async () => {
    const f = setup();
    f.io.fail = 'schema';
    await expect(f.run()).rejects.toMatchObject({ status: 503 });
  });
  it('validates controller headers and returns no-store/current ETag only after commit', async () => {
    const f = setup(),
      c = new PaymentMethodNameController(f.service),
      reply = { header: vi.fn().mockReturnThis() };
    await expect(
      c.update({ actor, headers: {} } as never, target, 'k', body, reply as never),
    ).rejects.toThrow();
    const result = await c.update(
      { actor, id: actor.requestId, headers: { 'if-match': '"v7"' } } as never,
      target,
      'k',
      body,
      reply as never,
    );
    expect(result.data.name).toBe('Tunai toko');
    expect(f.io.events.at(-1)).toBe('COMMIT');
    expect(reply.header).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(reply.header).toHaveBeenCalledWith('ETag', '"v8"');
  });
  it('is registered via the configuration module (SIP-06a); snapshots/DDL and core approval engine are untouched', () => {
    expect(readFileSync('apps/api/src/app.module.ts', 'utf8')).toContain(
      'PaymentConfigurationModule',
    );
    expect(readFileSync('apps/api/src/modules/payments/payments.module.ts', 'utf8')).not.toContain(
      'PaymentConfigurationModule',
    );
    const source = readFileSync(
      'apps/api/src/modules/payments/payment-method-name.service.ts',
      'utf8',
    );
    expect(source).toContain("setIsolationLevel('serializable')");
    expect(source).not.toMatch(/UPDATE (?:payment_cash_drafts|payment_receipts|approval_requests)/);
  });
});
