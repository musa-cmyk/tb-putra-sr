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
  OrganizationReadService,
  organizationPageSchema,
  type OrganizationRecord,
} from '../../src/modules/organization-context/organization-read.service.js';

const id = (n: number) => `d2000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 1,
  requestId: 'synthetic-organization',
};
function record(n = 1): OrganizationRecord {
  return {
    id: id(n + 10),
    code: `ORG-${n}`,
    name: `Synthetic ${n}`,
    active: true,
    version_no: 1,
    branch_id: null,
    branch_code: null,
    branch_name: null,
    default_warehouse_id: null,
    warehouse_code: null,
    warehouse_name: null,
    allow_sales_issue: null,
  };
}

// Existing Kysely fake-driver pattern: compiles real queries, never executes SQL.
class MemoryDriver implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  rows = [record(), record(2)];
  active = true;
  permission = true;
  settings: TransactionSettings | undefined;
  events: string[] = [];
  scopes: EffectiveScope[] = [
    {
      source: 'USER',
      source_id: actor.userId,
      scope_type: 'COMPANY',
      scope_id: actor.companyId,
      effect: 'ALLOW',
    },
  ];
  async init() {}
  async acquireConnection() {
    return this;
  }
  async releaseConnection() {}
  async destroy() {}
  async beginTransaction(_c: DatabaseConnection, settings: TransactionSettings) {
    this.settings = settings;
    this.events.push('begin');
  }
  async commitTransaction() {
    this.events.push('commit');
  }
  async rollbackTransaction() {
    this.events.push('rollback');
  }
  async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(query);
    let rows: unknown[];
    if (query.sql.startsWith('SET TRANSACTION READ ONLY')) rows = [];
    else if (query.sql.includes('FROM user_sessions s'))
      rows = this.active ? [{ captured_at: new Date('2026-11-02T00:00:00Z') }] : [];
    else if (query.sql.includes('bool_or'))
      rows = this.permission
        ? ['branch', 'warehouse', 'counter'].map((kind) => ({
            code: `admin.${kind}.read`,
            has_allow: true,
            has_deny: false,
          }))
        : [];
    else if (query.sql.includes("SELECT 'USER'::text")) rows = this.scopes;
    else if (/FROM "(branches|warehouses|counters)" r/.test(query.sql)) rows = this.rows;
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
  return { driver, reader: new OrganizationReadService(db, new AccessPolicyService(db)) };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.destroy()));
});

describe('ADM-02 / AC-GEN-004,019 organization directory (synthetic driver)', () => {
  it('reads each canonical resource with bound company, read-only snapshot and cursor', async () => {
    for (const kind of ['branch', 'warehouse', 'counter'] as const) {
      const { reader, driver } = setup();
      const result = await reader.read(actor, kind, { page_size: 1 });
      expect(result.items).toEqual([record()]);
      expect(result.next).toBeTypeOf('string');
      expect(result.dataAsOf).toBe('2026-11-02T00:00:00.000Z');
      expect(driver.settings?.isolationLevel).toBe('repeatable read');
      expect(driver.events.at(-1)).toBe('commit');
      const query = driver.queries.at(-1)!;
      expect(query.parameters).toContain(actor.companyId);
      expect(query.sql).toContain('r.company_id=');
      expect(query.sql).toContain('AND NOT');
      expect(query.sql).not.toMatch(
        /tax_number|tax_registration_no|address_json|password|phone|email/,
      );
      expect(driver.queries[0]!.sql).toBe('SET TRANSACTION READ ONLY');
    }
  });
  it('rejects changed filter, session or scope cursor before reading rows', async () => {
    const { reader, driver } = setup();
    const cursor = (await reader.read(actor, 'branch', { page_size: 1 })).next!;
    for (const options of [{ ...actor, sessionId: id(99) }, actor]) {
      const before = driver.queries.filter((q) => q.sql.includes('FROM "branches" r')).length;
      await expect(
        reader.read(options, 'branch', { page_size: 1, cursor, search: 'changed' }),
      ).rejects.toMatchObject({ status: 422 });
      expect(driver.queries.filter((q) => q.sql.includes('FROM "branches" r'))).toHaveLength(
        before,
      );
    }
    driver.scopes.push({
      source: 'USER',
      source_id: actor.userId,
      scope_type: 'BRANCH',
      scope_id: id(8),
      effect: 'DENY',
    });
    await expect(reader.read(actor, 'branch', { page_size: 1, cursor })).rejects.toMatchObject({
      status: 422,
    });
  });
  it('checks current permission/session before business rows and preserves safe scoped 404', async () => {
    const { reader, driver } = setup();
    driver.permission = false;
    await expect(reader.read(actor, 'branch', { page_size: 1 })).rejects.toMatchObject({
      status: 403,
    });
    expect(driver.queries.some((q) => q.sql.includes('FROM "branches" r'))).toBe(false);
    driver.permission = true;
    driver.active = false;
    await expect(reader.read(actor, 'branch', { page_size: 1 })).rejects.toMatchObject({
      status: 401,
    });
    driver.active = true;
    driver.rows = [];
    await expect(reader.read(actor, 'counter', { page_size: 1 }, id(88))).rejects.toMatchObject({
      status: 404,
      code: 'RESOURCE_NOT_FOUND',
    });
    expect(driver.queries.at(-1)!.sql).toContain('r.default_warehouse_id');
    expect(driver.events.at(-1)).toBe('rollback');
  });
  it('binds DENY and counter hierarchy in SQL, rejecting malformed query and opaque cursor', async () => {
    const { reader, driver } = setup();
    driver.scopes.push({
      source: 'ROLE',
      source_id: id(5),
      scope_type: 'WAREHOUSE',
      scope_id: id(6),
      effect: 'DENY',
    });
    await reader.read(actor, 'counter', { page_size: 25, search: '100%_\\' });
    const query = driver.queries.at(-1)!;
    expect(query.sql).toContain('"r"."default_warehouse_id"');
    expect(query.parameters).toContain(id(6));
    expect(query.parameters).toContain('%100\\%\\_\\\\%');
    expect(organizationPageSchema.safeParse({ company_id: id(99) }).success).toBe(false);
    expect(organizationPageSchema.safeParse({ active: 'unknown' }).success).toBe(false);
    await expect(
      reader.read(actor, 'counter', { page_size: 25, cursor: 'bad' }),
    ).rejects.toMatchObject({ status: 422 });
  });
});
