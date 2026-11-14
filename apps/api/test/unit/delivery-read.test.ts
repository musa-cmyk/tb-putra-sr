import { afterEach, describe, expect, it } from 'vitest';
import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  type QueryResult,
  type TransactionSettings,
} from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import {
  AccessPolicyService,
  type EffectiveScope,
} from '../../src/modules/identity-access/access-policy.service.js';
import {
  DeliveryReadService,
  deliveryPageSchema,
} from '../../src/modules/delivery/delivery-read.service.js';

const id = (n: number) => `db000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 1,
  requestId: 'synthetic-delivery',
};
const row = (n = 1) => ({
  id: id(10 + n),
  document_no: `DO-${n}`,
  version_no: 1,
  status: 'WAITING',
  branch_id: id(4),
  source_warehouse_id: id(5),
  warehouse_code: 'WH-SYNTHETIC',
  warehouse_name: 'Synthetic warehouse',
  sales_order_id: id(6),
  scheduled_date: null,
});
class MemoryDriver implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  events: string[] = [];
  settings: TransactionSettings | undefined;
  active = true;
  permission = true;
  ready = true;
  missingSchema = false;
  failCommit = false;
  rows = [row(), row(2)];
  scopes: EffectiveScope[] = [
    {
      source: 'USER',
      source_id: actor.userId,
      scope_type: 'COMPANY',
      scope_id: actor.companyId,
      effect: 'ALLOW',
    },
  ];
  lines = [
    {
      id: id(20),
      line_no: 1,
      sku_id: id(21),
      sales_order_item_id: id(22),
      planned_qty_base: '999999999999999.9999',
      dispatched_qty_base: '1.0000',
      delivered_qty_base: '0.0000',
      returned_qty_base: '0.0000',
    },
  ];
  assignments = [
    {
      id: id(30),
      occurred_at: new Date('2026-11-02T00:00:00Z'),
      driver_employee_id: id(31),
      vehicle_reference: null,
      unassigned_at: null as Date | null,
    },
  ];
  attempts = [
    {
      id: id(40),
      attempt_no: 1,
      outcome: 'FAILED',
      dispatch_at: new Date('2026-11-02T00:00:00Z'),
      arrived_at: null,
      completed_at: null,
      return_received_at: null,
      has_pod: false,
    },
  ];
  async init() {}
  async acquireConnection() {
    return this;
  }
  async releaseConnection() {}
  async destroy() {}
  async beginTransaction(_c: DatabaseConnection, s: TransactionSettings) {
    this.settings = s;
    this.events.push('begin');
  }
  async commitTransaction() {
    if (this.failCommit) throw new Error('synthetic commit failure');
    this.events.push('commit');
  }
  async rollbackTransaction() {
    this.events.push('rollback');
  }
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(q);
    let rows: unknown[];
    if (q.sql.startsWith('SET TRANSACTION')) rows = [];
    else if (q.sql.includes('FROM user_sessions s'))
      rows = this.active ? [{ captured_at: new Date('2026-11-02T00:00:00Z') }] : [];
    else if (q.sql.includes('bool_or'))
      rows = this.permission
        ? [{ code: 'delivery.order.read', has_allow: true, has_deny: false }]
        : [];
    else if (q.sql.includes("SELECT 'USER'::text")) rows = this.scopes;
    else if (q.sql.includes("to_regclass('delivery_orders')")) rows = [{ ready: this.ready }];
    else if (q.sql.includes('FROM delivery_orders d')) {
      if (this.missingSchema)
        throw Object.assign(new Error('synthetic private schema text'), { code: '42P01' });
      rows = this.rows;
    } else if (q.sql.includes('FROM delivery_order_items')) rows = this.lines;
    else if (q.sql.includes('FROM delivery_assignments')) rows = this.assignments;
    else if (q.sql.includes('FROM delivery_attempts a')) rows = this.attempts;
    else throw new Error('Unexpected query in synthetic driver');
    return { rows: rows as R[] };
  }
  streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('No streaming in fixture');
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
  return { driver, service: new DeliveryReadService(db, new AccessPolicyService(db)) };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
});

describe('DLV-01/03 / AC-DLV-01-01/02 scoped delivery read (synthetic driver)', () => {
  it('compiles bound filters and DENY precedence within a read-only company snapshot', async () => {
    const { driver, service } = setup();
    driver.scopes.push({
      source: 'USER',
      source_id: actor.userId,
      scope_type: 'WAREHOUSE',
      scope_id: id(90),
      effect: 'DENY',
    });
    const result = await service.read(actor, {
      limit: 1,
      search: "%_' OR true",
      status: 'WAITING',
      warehouse_id: id(5),
      scheduled_from: '2026-11-01',
      scheduled_to: '2026-11-03',
    });
    expect(result.items).toEqual([row()]);
    expect(result.next).toBeTypeOf('string');
    expect(driver.settings?.isolationLevel).toBe('repeatable read');
    expect(driver.queries[0]?.sql).toBe('SET TRANSACTION READ ONLY');
    const q = driver.queries.at(-1)!;
    expect(q.sql).toContain('d.company_id=');
    // TXN_BRANCH has no deleted_at; cancelled/historical delivery records remain readable.
    expect(q.sql).not.toContain('d.deleted_at');
    expect(q.sql).toContain('AND NOT');
    expect(q.parameters).toContain(id(90));
    expect(q.sql).not.toContain('OR true');
    expect(q.sql).not.toMatch(/phone|address|cod_amount|delivery_fee|signature|latitude/);
    expect(driver.events.at(-1)).toBe('commit');
  });
  it('rejects cursor reuse after filter, actor or scope changes before reading delivery rows', async () => {
    const { driver, service } = setup();
    const cursor = (await service.read(actor, { limit: 1 })).next!;
    const count = driver.queries.filter((q) => q.sql.includes('FROM delivery_orders d')).length;
    for (const [a, f] of [
      [actor, { limit: 1, cursor, status: 'READY' as const }],
      [
        { ...actor, sessionId: id(99) },
        { limit: 1, cursor },
      ],
    ] as const)
      await expect(service.read(a, f)).rejects.toMatchObject({ status: 422 });
    driver.scopes = [];
    await expect(service.read(actor, { limit: 1, cursor })).rejects.toMatchObject({ status: 422 });
    expect(driver.queries.filter((q) => q.sql.includes('FROM delivery_orders d'))).toHaveLength(
      count,
    );
  });
  it('checks current permission/session before schema or business rows', async () => {
    const { driver, service } = setup();
    driver.permission = false;
    await expect(service.read(actor, { limit: 25 })).rejects.toMatchObject({ status: 403 });
    driver.active = false;
    await expect(service.read(actor, { limit: 25 })).rejects.toMatchObject({ status: 401 });
    expect(
      driver.queries.some(
        (q) => q.sql.includes('to_regclass') || q.sql.includes('FROM delivery_orders d'),
      ),
    ).toBe(false);
  });
  it('withholds missing/incompatible schema instead of returning empty success or raw SQL errors', async () => {
    const { driver, service } = setup();
    driver.ready = false;
    await expect(service.read(actor, { limit: 25 })).rejects.toMatchObject({
      status: 503,
      code: 'DELIVERY_READ_UNAVAILABLE',
    });
    driver.ready = true;
    driver.missingSchema = true;
    await expect(service.read(actor, { limit: 25 })).rejects.toMatchObject({
      status: 503,
      message: 'Delivery view is unavailable',
    });
    expect(driver.events.at(-1)).toBe('rollback');
  });
  it('returns exact quantities and ordered assignment/attempt metadata from one transaction', async () => {
    const { driver, service } = setup();
    const result = await service.read(actor, { limit: 1 }, row().id);
    expect(result.detail?.items[0]?.planned_qty_base).toBe('999999999999999.9999');
    expect(result.detail?.assignments[0]?.occurred_at).toBe('2026-11-02T00:00:00.000Z');
    expect(result.detail?.attempts[0]?.has_pod).toBe(false);
    expect(driver.events).toEqual(['begin', 'commit']);
    for (const q of driver.queries.filter((q) =>
      /FROM delivery_(?:order_items|assignments|attempts)/.test(q.sql),
    ))
      expect(q.parameters).toEqual(expect.arrayContaining([actor.companyId, row().id]));
    expect(
      driver.queries.every((q) => !/^\s*(INSERT|UPDATE|DELETE|ALTER|CREATE)\b/i.test(q.sql)),
    ).toBe(true);
  });
  it('preserves scoped 404 and never reads children before finding a scoped parent', async () => {
    const { driver, service } = setup();
    driver.rows = [];
    await expect(service.read(actor, { limit: 1 }, id(99))).rejects.toMatchObject({ status: 404 });
    expect(driver.queries.some((q) => q.sql.includes('FROM delivery_order_items'))).toBe(false);
  });
  it('withholds overlarge or ambiguous history and results when commit fails', async () => {
    const { driver, service } = setup();
    driver.lines = Array.from({ length: 1001 }, () => driver.lines[0]!);
    await expect(service.read(actor, { limit: 1 }, row().id)).rejects.toMatchObject({
      status: 503,
    });
    driver.lines = driver.lines.slice(0, 1);
    driver.assignments.push({ ...driver.assignments[0]!, id: id(32) });
    await expect(service.read(actor, { limit: 1 }, row().id)).rejects.toMatchObject({
      status: 503,
    });
    driver.assignments = driver.assignments.slice(0, 1);
    driver.failCommit = true;
    await expect(service.read(actor, { limit: 1 }, row().id)).rejects.toThrow(
      'synthetic commit failure',
    );
  });
  it('validates only supported filters, real dates, range and bounded page size', () => {
    for (const q of [
      { limit: 101 },
      { status: 'DELAYED' },
      { scheduled_from: '2026-02-30' },
      { scheduled_from: '2026-11-03', scheduled_to: '2026-11-01' },
      { include_contact: true },
    ])
      expect(deliveryPageSchema.safeParse(q).success).toBe(false);
    expect(deliveryPageSchema.parse({}).limit).toBe(25);
  });
});
