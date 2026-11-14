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
import type { DatabaseSchema, JsonValue } from '@tbpsr/database';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { OrganizationNameService } from '../../src/modules/organization-context/organization-name.service.js';
import { OrganizationNameController } from '../../src/modules/organization-context/organization-name.controller.js';
import type { AuthenticatedRequest } from '../../src/common/contracts.js';
import type { FastifyReply } from 'fastify';

const id = (n: number) => `da000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 1,
  requestId: 'synthetic-name-edit',
};
const target = id(4);
const body = { name: '  Gudang   Baru ', comment: 'Koreksi nama tampilan', expected_version: 1 };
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
class MemoryDriver implements Driver, DatabaseConnection {
  state = {
    row: {
      id: target,
      name: 'Nama lama',
      version_no: 1,
      branch_id: id(5) as string | null,
      default_warehouse_id: id(6) as string | null,
      code: 'ORG-1',
      active: true,
      public_enabled: false,
    },
    keys: [] as Journal[],
    audit: [] as unknown[],
    outbox: [] as unknown[],
  };
  pending: typeof this.state | null = null;
  queries: CompiledQuery[] = [];
  events: string[] = [];
  permission = true;
  sessionActive = true;
  hidden = false;
  policy = false;
  fail: 'audit' | 'outbox' | 'commit' | null = null;
  async init() {}
  async acquireConnection() {
    return this;
  }
  async releaseConnection() {}
  async destroy() {}
  async beginTransaction() {
    this.pending = structuredClone(this.state);
    this.events.push('begin');
  }
  async commitTransaction() {
    if (this.fail === 'commit') throw new Error('Synthetic commit failure');
    this.state = this.pending!;
    this.pending = null;
    this.events.push('commit');
  }
  async rollbackTransaction() {
    this.pending = null;
    this.events.push('rollback');
  }
  async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(query);
    const p = query.parameters;
    const tx = this.pending!;
    let rows: unknown[] = [];
    if (query.sql.includes('FROM user_sessions s'))
      rows = this.sessionActive ? [{ id: actor.sessionId }] : [];
    else if (query.sql.includes('bool_or'))
      rows = this.permission
        ? ['branch', 'warehouse', 'counter'].map((kind) => ({
            code: `admin.${kind}.update`,
            has_allow: true,
            has_deny: false,
          }))
        : [];
    else if (query.sql.includes("SELECT 'USER'::text"))
      rows = [
        {
          source: 'USER',
          source_id: actor.userId,
          scope_type: 'COMPANY',
          scope_id: actor.companyId,
          effect: 'ALLOW',
        },
      ];
    else if (/FROM "(branches|warehouses|counters)" r/.test(query.sql))
      rows = this.hidden ? [] : [structuredClone(tx.row)];
    else if (query.sql.includes('pg_advisory_xact_lock')) rows = [];
    else if (query.sql.includes('FROM idempotency_keys'))
      rows = tx.keys.filter(
        (x) => x.company_id === p[0] && x.scope === p[1] && x.key_value === p[2],
      );
    else if (query.sql.includes('INSERT INTO idempotency_keys'))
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
    else if (query.sql.includes('UPDATE idempotency_keys SET')) {
      const key = tx.keys.find((x) => x.id === p[5])!;
      Object.assign(key, {
        response_code: p[0],
        response_json: JSON.parse(String(p[1])),
        resource_type: p[2],
        resource_id: p[3],
      });
    } else if (query.sql.includes('FROM approval_policies p'))
      rows = this.policy ? [{ id: id(20) }] : [];
    else if (/UPDATE "(branches|warehouses|counters)"/.test(query.sql)) {
      expect(p[2]).toBe(actor.companyId);
      expect(p[3]).toBe(target);
      expect(p[4]).toBe(tx.row.version_no);
      tx.row.name = String(p[0]);
      tx.row.version_no += 1;
      rows = [{ id: target, name: tx.row.name, version_no: tx.row.version_no }];
    } else throw new Error('Unexpected synthetic query');
    return { rows: rows as R[] };
  }
  streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('No streaming');
  }
}
const databases: Kysely<DatabaseSchema>[] = [];
function setup() {
  const driver = new MemoryDriver();
  const db = new Kysely<DatabaseSchema>({
    dialect: {
      createDriver: () => driver,
      createAdapter: () => new PostgresAdapter(),
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createIntrospector: (d) => new PostgresIntrospector(d),
    },
  });
  databases.push(db);
  const audit = new AuditService();
  const outbox = new OutboxService();
  const idem = new IdempotencyService();
  const a = vi.spyOn(audit, 'append').mockImplementation(async (_trx, input) => {
    driver.pending!.audit.push(input);
    if (driver.fail === 'audit') throw new Error('Synthetic audit failure');
    return id(50);
  });
  const o = vi.spyOn(outbox, 'append').mockImplementation(async (_trx, input) => {
    driver.pending!.outbox.push(input);
    if (driver.fail === 'outbox') throw new Error('Synthetic outbox failure');
    return id(51);
  });
  const claim = vi.spyOn(idem, 'claim');
  return {
    driver,
    service: new OrganizationNameService(db, new AccessPolicyService(db), audit, outbox, idem),
    a,
    o,
    claim,
  };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.destroy()));
});

describe('ADM-02 / AC-GEN-004,008,009,010 name-only command with synthetic transaction driver', () => {
  it('updates only normalized name/version and binds audit, event and receipt to the same transaction', async () => {
    for (const kind of ['branch', 'warehouse', 'counter'] as const) {
      const f = setup();
      const result = await f.service.update(actor, kind, target, 'name-intent', 1, body);
      expect(result).toEqual({ id: target, name: 'Gudang Baru', version_no: 2 });
      expect(f.driver.state.row).toMatchObject({
        code: 'ORG-1',
        active: true,
        branch_id: id(5),
        default_warehouse_id: id(6),
      });
      const update = f.driver.queries.find((q) => /UPDATE "/.test(q.sql))!;
      expect(update.sql).not.toMatch(
        /SET (?:code|active|branch_id|default_warehouse_id|allow_sales_issue)/,
      );
      expect(f.a.mock.calls[0]![0]).toBe(f.o.mock.calls[0]![0]);
      expect(f.a.mock.calls[0]![0]).toBe(f.claim.mock.calls[0]![0]);
      expect(f.driver.state.audit).toHaveLength(1);
      expect(f.driver.state.outbox).toHaveLength(1);
      expect(f.driver.state.keys[0]!.response_json).toEqual(result);
    }
  });
  it('replays the original receipt with UUID case aliases, rejects changed payload, and rechecks current authority', async () => {
    const f = setup();
    const original = await f.service.update(
      actor,
      'branch',
      target.toUpperCase(),
      'same-intent',
      1,
      body,
    );
    expect(await f.service.update(actor, 'branch', target, 'same-intent', 1, body)).toEqual(
      original,
    );
    await expect(
      f.service.update(actor, 'branch', target, 'same-intent', 1, { ...body, name: 'Berbeda' }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(f.driver.state.row.version_no).toBe(2);
    expect(f.driver.state.audit).toHaveLength(1);
    f.driver.policy = true; // replay is a completed receipt, not a new policy-bypassing write
    expect(await f.service.update(actor, 'branch', target, 'same-intent', 1, body)).toEqual(
      original,
    );
    f.driver.permission = false;
    await expect(
      f.service.update(actor, 'branch', target, 'same-intent', 1, body),
    ).rejects.toMatchObject({ status: 403 });
  });
  it('holds writes on stale version, hidden scope, revoked session and configured approval', async () => {
    for (const mode of ['version', 'scope', 'session', 'approval', 'published'] as const) {
      const f = setup();
      if (mode === 'scope') f.driver.hidden = true;
      if (mode === 'session') f.driver.sessionActive = false;
      if (mode === 'approval') f.driver.policy = true;
      if (mode === 'published') f.driver.state.row.public_enabled = true;
      await expect(
        f.service.update(
          actor,
          mode === 'published' ? 'branch' : 'counter',
          target,
          'blocked',
          mode === 'version' ? 2 : 1,
          {
            ...body,
            expected_version: mode === 'version' ? 2 : 1,
          },
        ),
      ).rejects.toMatchObject({
        status: { version: 409, scope: 404, session: 401, approval: 409, published: 409 }[mode],
      });
      expect(f.driver.state.row.version_no).toBe(1);
      expect(f.driver.state.audit).toHaveLength(0);
      expect(f.driver.state.keys).toHaveLength(0);
      expect(f.driver.queries.some((q) => /UPDATE "/.test(q.sql))).toBe(false);
    }
  });
  it('rejects structural fields, fake approval and incompatible version/name inputs before any query', async () => {
    for (const extra of [
      { active: false },
      { branch_id: id(8) },
      { code: 'NEW' },
      { default_warehouse_id: id(9) },
      { allow_sales_issue: false },
      { approval_id: id(10) },
    ]) {
      const f = setup();
      await expect(
        f.service.update(actor, 'warehouse', target, 'bad-body', 1, { ...body, ...extra }),
      ).rejects.toBeDefined();
      expect(f.driver.queries).toHaveLength(0);
    }
    const f = setup();
    await expect(
      f.service.update(actor, 'counter', target, 'bad-name', 1, { ...body, name: 'x'.repeat(97) }),
    ).rejects.toBeDefined();
    await expect(
      f.service.update(actor, 'counter', target, 'bad-version', 1, {
        ...body,
        expected_version: 2,
      }),
    ).rejects.toMatchObject({ status: 422 });
  });
  it('does not expose a result or commit partial state when audit, outbox or commit fails in the model', async () => {
    for (const stage of ['audit', 'outbox', 'commit'] as const) {
      const f = setup();
      f.driver.fail = stage;
      await expect(f.service.update(actor, 'branch', target, 'failure', 1, body)).rejects.toThrow(
        'Synthetic',
      );
      expect(f.driver.state.row.version_no).toBe(1);
      expect(f.driver.state.keys).toHaveLength(0);
      expect(f.driver.state.audit).toHaveLength(0);
      expect(f.driver.state.outbox).toHaveLength(0);
      expect(f.driver.events.at(-1)).toBe('rollback');
    }
  });
  it('requires a strong current If-Match at the controller boundary without starting HTTP', async () => {
    const f = setup();
    const c = new OrganizationNameController(f.service);
    const reply = { header: vi.fn().mockReturnThis() } as unknown as FastifyReply;
    const req = (match: string | undefined) =>
      ({
        actor,
        id: actor.requestId,
        headers: { 'if-match': match },
      }) as unknown as AuthenticatedRequest;
    await expect(c.branch(req(undefined), target, 'key', body, reply)).rejects.toBeDefined();
    await expect(c.branch(req('garbagev1'), target, 'key', body, reply)).rejects.toBeDefined();
    expect(f.driver.queries).toHaveLength(0);
    const result = await c.branch(req('"v1"'), target, 'key', body, reply);
    expect(result.data.version_no).toBe(2);
    expect(reply.header).toHaveBeenCalledWith('ETag', '"v2"');
  });
});
