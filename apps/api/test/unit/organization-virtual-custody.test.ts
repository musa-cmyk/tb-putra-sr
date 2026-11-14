import { afterEach, describe, expect, it } from 'vitest';
import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  sql,
  type Driver,
  type DatabaseConnection,
  type CompiledQuery,
  type QueryResult,
} from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { OrganizationDependenciesService } from '../../src/modules/organization-context/organization-dependencies.service.js';
import { transferTransitQuery } from '../../src/modules/inventory/stock-transfer-evidence.js';
const company = 'b6000000-0000-4000-8000-000000000001',
  target = 'b6000000-0000-4000-8000-000000000002';
// Compilation and control flow only: this fixture does not execute SQL arithmetic.
class Boundary implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  result: Record<string, unknown> = {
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
  async init() {}
  async acquireConnection() {
    return this;
  }
  async releaseConnection() {}
  async destroy() {}
  async beginTransaction() {}
  async commitTransaction() {}
  async rollbackTransaction() {}
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(q);
    return { rows: [this.result] as R[] };
  }
  streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('No streaming');
  }
}
const databases: Kysely<DatabaseSchema>[] = [];
function fixture() {
  const boundary = new Boundary();
  const db = new Kysely<DatabaseSchema>({
    dialect: {
      createDriver: () => boundary,
      createAdapter: () => new PostgresAdapter(),
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createIntrospector: (k) => new PostgresIntrospector(k),
    },
  });
  databases.push(db);
  return { db, boundary, guard: new OrganizationDependenciesService() };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
});
function balanced(sqlText: string) {
  const text = sqlText.replace(/'(?:''|[^'])*'/g, "''").replace(/"(?:""|[^"])*"/g, '""');
  let depth = 0;
  let minimum = 0;
  for (const c of text) {
    if (c === '(') depth++;
    if (c === ')') depth--;
    minimum = Math.min(minimum, depth);
  }
  expect(minimum).toBeGreaterThanOrEqual(0);
  expect(depth).toBe(0);
}
describe('DEC-F2A5-03/04 virtual custody source query, no PostgreSQL or native runtime', () => {
  it('preserves scalar transfer-ID binding and treats arbitrary strings as values, never SQL fragments', () => {
    const f = fixture();
    for (const transfer of [target, "' OR true --"]) {
      const q = transferTransitQuery(company, transfer).compile(f.db);
      expect(q.parameters).toEqual([company, transfer, transfer, transfer]);
      expect(q.sql).not.toContain(transfer);
      expect(q.sql).toContain('GROUP BY ledger.sku_id');
      for (const kind of ['TRANSFER_DISPATCH', 'TRANSFER_RECEIPT', 'TRANSFER_DISCREPANCY'])
        expect(q.sql).toContain(kind);
      balanced(q.sql);
    }
  });
  it('compiles the trusted correlated ID as an identifier and keeps company a bound value', () => {
    const f = fixture(),
      q = transferTransitQuery(company, sql.ref('transfer.id')).compile(f.db);
    expect(q.parameters).toEqual([company]);
    expect(q.sql.match(/"transfer"\."id"/g)).toHaveLength(3);
    balanced(q.sql);
  });
  it('uses per-transfer/per-SKU custody for either endpoint without excluding terminal transfer evidence', async () => {
    for (const kind of ['branch', 'warehouse'] as const) {
      const f = fixture();
      await expect(
        f.db.transaction().execute((trx) => f.guard.assertClear(trx, company, kind, target)),
      ).rejects.toMatchObject({ status: 503 });
      const q = f.boundary.queries[0]!;
      expect(q.sql).toContain('CROSS JOIN LATERAL');
      expect(q.sql).toContain('GROUP BY ledger.sku_id');
      expect(q.sql).toContain('custody.remaining<>0');
      expect(q.sql).toContain(`transfer.source_${kind}_id`);
      expect(q.sql).toContain(`transfer.destination_${kind}_id`);
      expect(q.sql).not.toContain('transfer.status');
      expect(q.sql).toContain('FULL JOIN virtual_balances');
      expect(q.sql).toContain('e.qty<0');
      expect(q.sql).toContain('event.company_id=ledger.company_id');
      expect(q.sql).toContain('origin.company_id=event.company_id');
      expect(q.parameters).toContain(company);
      expect(q.parameters).toContain(target);
      balanced(q.sql);
    }
  });
  it.each(['knownOutstanding', 'unattributed', 'emptyPartial'] as const)(
    'keeps the %s result fail-closed without treating a fake result as real custody proof',
    async (mode) => {
      const f = fixture();
      if (mode === 'knownOutstanding') f.boundary.result.stock = true;
      if (mode === 'unattributed') f.boundary.result.virtual_unknown = true;
      await expect(
        f.db.transaction().execute((trx) => f.guard.assertClear(trx, company, 'warehouse', target)),
      ).rejects.toMatchObject({ status: mode === 'knownOutstanding' ? 409 : 503 });
      expect(f.boundary.queries).toHaveLength(1);
    },
  );
  it('does not assign inventory ownership to a counter', async () => {
    const f = fixture();
    await expect(
      f.db.transaction().execute((trx) => f.guard.assertClear(trx, company, 'counter', target)),
    ).rejects.toMatchObject({ status: 503 });
    const q = f.boundary.queries[0]!;
    expect(q.sql).toMatch(/WHERE transfer\.company_id=\$\d+ AND false\s+AND custody\.remaining<>0/);
    expect(q.sql).toMatch(/\(false\) AS virtual_unknown/);
    balanced(q.sql);
  });
  it('rejects a missing virtual-evidence field rather than accepting an incomplete adapter response', async () => {
    const f = fixture();
    delete f.boundary.result.virtual_unknown;
    await expect(
      f.db.transaction().execute((trx) => f.guard.assertClear(trx, company, 'branch', target)),
    ).rejects.toMatchObject({ status: 503 });
  });
});
