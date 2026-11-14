import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type Driver,
  type DatabaseConnection,
  type QueryResult,
  type CompiledQuery,
} from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../src/common/contracts.js';
import {
  InventoryPostingService,
  type InventoryPostingCommand,
} from '../../src/modules/inventory/inventory-posting.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { OrganizationDependenciesService } from '../../src/modules/organization-context/organization-dependencies.service.js';
const id = (n: number) => `a9000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor: ActorContext = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 1,
  requestId: id(4),
};
const references = {
  sku_id: id(5),
  base_unit_id: id(6),
  stock_location_id: id(7),
  branch_id: id(8),
  warehouse_id: id(9),
  sku_unit_id: id(10),
  conversion_to_base: '1.00000000',
  unit_decimal_scale: 4,
};
const canonical = {
  posting_type: 'STOCK_ADJUSTMENT',
  reference_type: 'SYNTHETIC',
  reference_id: id(11),
  stock_location_id: id(7),
  sku_id: id(5),
  quantity: '1.0000',
  movement_type: 'ADJUSTMENT_IN',
  sku_unit_id: id(10),
  reason_code_id: null,
  occurred_at: '2026-11-02T00:00:00Z',
  correlation_id: id(12),
  reversal_of_id: null,
  source_system: null,
  external_id: null,
};
// No SQL engine / network / native calls. Effectful SQL is deliberately rejected.
class Boundary implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  warehouses = [{ id: id(21) }, { id: id(9) }, { id: id(21) }];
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
    if (q.sql.includes('pg_advisory_xact_lock')) return { rows: [] };
    if (q.sql.includes('WITH locations AS')) return { rows: [this.known] as R[] };
    if (q.sql.includes('SELECT id FROM warehouses')) return { rows: this.warehouses as R[] };
    throw new Error('EFFECT_SQL_FORBIDDEN');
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
  const idem = new IdempotencyService();
  vi.spyOn(idem, 'claim').mockResolvedValue({ id: id(13), replay: false });
  const service = new InventoryPostingService(db, new AuditService(), idem, new OutboxService());
  type Internal = {
    canonicalCommand: (...args: unknown[]) => typeof canonical;
    assertTrustedActor: (...args: unknown[]) => Promise<void>;
    resolveReferences: (...args: unknown[]) => Promise<typeof references>;
    resolveQuantity: (...args: unknown[]) => string;
    assertMovementNotFrozen: (...args: unknown[]) => Promise<void>;
  };
  const internal = service as unknown as Internal;
  vi.spyOn(internal, 'canonicalCommand').mockReturnValue(canonical);
  vi.spyOn(internal, 'assertTrustedActor').mockResolvedValue(undefined);
  const resolve = vi.spyOn(internal, 'resolveReferences').mockResolvedValue(references);
  vi.spyOn(internal, 'resolveQuantity').mockReturnValue('1.0000');
  vi.spyOn(internal, 'assertMovementNotFrozen').mockResolvedValue(undefined);
  const post = (batch: boolean) =>
    db
      .transaction()
      .execute((trx) =>
        batch
          ? service.postBatchWithinTransaction(trx, actor, 'synthetic-key', [
              canonical as unknown as InventoryPostingCommand,
            ])
          : service.postWithinTransaction(
              trx,
              actor,
              'synthetic-key',
              canonical as unknown as InventoryPostingCommand,
            ),
      );
  return { db, boundary, resolve, post };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
  vi.restoreAllMocks();
});
describe('Source and scripted SQL boundary for obligations and existing warehouse lock protocol', () => {
  it.each([false, true])(
    'rejects stale active references after the warehouse barrier, batch=%s',
    async (batch) => {
      const f = fixture();
      f.resolve
        .mockResolvedValueOnce(references)
        .mockRejectedValueOnce(
          new AppError(
            404,
            'RESOURCE_NOT_FOUND',
            'Synthetic organization became inactive while waiting',
          ),
        );
      await expect(f.post(batch)).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
      expect(f.resolve).toHaveBeenCalledTimes(2);
      expect(f.boundary.queries.some((q) => q.sql.includes('INSERT'))).toBe(false);
      expect(
        f.boundary.queries.some((q) =>
          q.parameters.includes(`inventory-warehouse:${actor.companyId}:${id(9)}`),
        ),
      ).toBe(true);
    },
  );
  it('refuses a changed organization/UOM binding rather than silently switching the locked warehouse or quantity snapshot', async () => {
    for (const changed of [
      { warehouse_id: id(22) },
      { branch_id: id(23) },
      { sku_unit_id: id(24) },
      { conversion_to_base: '2.00000000' },
      { unit_decimal_scale: 2 },
    ]) {
      const f = fixture();
      f.resolve
        .mockResolvedValueOnce(references)
        .mockResolvedValueOnce({ ...references, ...changed });
      await expect(f.post(false)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      expect(f.boundary.queries.some((q) => q.sql.includes('INSERT'))).toBe(false);
    }
  });
  it('keeps an unchanged binding eligible for the existing posting path, without claiming a database post', async () => {
    for (const batch of [false, true]) {
      const f = fixture();
      await expect(f.post(batch)).rejects.toThrow('EFFECT_SQL_FORBIDDEN');
      expect(f.resolve).toHaveBeenCalledTimes(2);
      expect(f.boundary.queries.at(-1)!.sql).toContain('INSERT INTO inventory_postings');
    }
  });
  it('reuses ordered unique canonical warehouse barriers for branch/warehouse, never takes a counter inventory lock', async () => {
    const f = fixture(),
      guard = new OrganizationDependenciesService();
    await f.db
      .transaction()
      .execute((trx) => guard.lockInventory(trx, actor.companyId, 'branch', id(8)));
    expect(
      f.boundary.queries.filter((q) => q.sql.includes('pg_advisory')).map((q) => q.parameters[0]),
    ).toEqual([
      `inventory-warehouse:${actor.companyId}:${id(9)}`,
      `inventory-warehouse:${actor.companyId}:${id(21)}`,
    ]);
    f.boundary.queries = [];
    await f.db
      .transaction()
      .execute((trx) => guard.lockInventory(trx, actor.companyId, 'counter', id(30)));
    expect(f.boundary.queries).toHaveLength(0);
    await f.db
      .transaction()
      .execute((trx) => guard.lockInventory(trx, actor.companyId, 'warehouse', id(9)));
    expect(f.boundary.queries.at(-1)!.parameters).toContain(
      `inventory-warehouse:${actor.companyId}:${id(9)}`,
    );
  });
  it('reads real supplier-draft lineage, treats unbound draft lines as UNKNOWN and never clears incomplete obligations', async () => {
    for (const mode of ['partialEmpty', 'supplierDraft', 'unboundDraft'] as const) {
      const f = fixture(),
        guard = new OrganizationDependenciesService();
      if (mode === 'supplierDraft') f.boundary.known.documents = true;
      if (mode === 'unboundDraft') f.boundary.known.document_unknown = true;
      await expect(
        f.db
          .transaction()
          .execute((trx) => guard.assertClear(trx, actor.companyId, 'warehouse', id(9))),
      ).rejects.toMatchObject({ status: mode === 'supplierDraft' ? 409 : 503 });
      const q = f.boundary.queries.find((q) => q.sql.includes('WITH locations AS'))!;
      expect(q.sql).toContain('supplier_invoice_items');
      expect(q.sql).toContain('goods_receipt_item_id');
      expect(q.sql).toContain('supplier_invoices');
      expect(q.sql).toContain("i.status='DRAFT'");
      expect(q.parameters).toContain(actor.companyId);
      expect(q.parameters).toContain(id(9));
    }
  });
});
