import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type Driver,
  type DatabaseConnection,
  type CompiledQuery,
  type QueryResult,
} from 'kysely';
import type { DatabaseSchema, Database } from '@tbpsr/database';
import type { ApprovalAdapterContext } from '../../src/modules/approvals/approval-subject-adapter.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { StockTransferService } from '../../src/modules/inventory/stock-transfer.service.js';
import {
  StockTransferDiscrepancyApprovalAdapter,
  TRANSFER_DISCREPANCY_ACTION,
} from '../../src/modules/inventory/stock-transfer-discrepancy-approval.adapter.js';
import type { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import type { ApprovalRequestService } from '../../src/modules/approvals/approval-request.service.js';
import type { AuditService } from '../../src/modules/audit/audit.service.js';
import type { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import type { OutboxService } from '../../src/modules/outbox/outbox.service.js';

const id = (n: number) => `b7000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 1,
  requestId: id(4),
};
const parent = {
  id: id(5),
  company_id: actor.companyId,
  source_branch_id: id(6),
  source_warehouse_id: id(9),
  destination_branch_id: id(7),
  destination_warehouse_id: id(8),
  reason_code_id: id(10),
  correlation_id: id(11),
  version_no: 1,
  status: 'APPROVED',
};
const line = {
  id: id(12),
  sku_id: id(13),
  source_stock_location_id: id(14),
  destination_stock_location_id: id(15),
  requested_qty_base: '2.0000',
  shipped_qty_base: '2.0000',
  accounted_qty_base: '0.0000',
};
const discrepancy = {
  ...parent,
  id: id(20),
  stock_transfer_id: parent.id,
  stock_transfer_item_id: line.id,
  sku_id: line.sku_id,
  category: 'SHORT_RECEIPT',
  quantity_base: '1.0000',
  status: 'PENDING_APPROVAL',
  approval_request_id: id(21),
  notes: null,
};
const transit = id(16),
  quarantine = id(17),
  unit = id(18);
const stop = new Error('FIRST_WRITE_BOUNDARY');
// Scripted query results and first-write sentinels, never a PostgreSQL connection.
class Boundary implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  writes: CompiledQuery[] = [];
  postingCalls = 0;
  active = false;
  locationActive = true;
  permissionAllowed = true;
  scopeAllowed = true;
  changeAtBarrier: 'warehouse' | 'location' | 'permission' | 'scope' | null = null;
  replay = false;
  receiptOnlyShortage = false;
  receiptDamaged = false;
  discrepancyCategory = 'SHORT_RECEIPT';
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
    let rows: unknown[] = [];
    const s = q.sql;
    if (s.includes('pg_advisory_xact_lock')) {
      if (String(q.parameters[0]).startsWith('inventory-warehouse:')) {
        if (this.changeAtBarrier === 'warehouse') this.active = false;
        if (this.changeAtBarrier === 'location') this.locationActive = false;
        if (this.changeAtBarrier === 'permission') this.permissionAllowed = false;
        if (this.changeAtBarrier === 'scope') this.scopeAllowed = false;
      }
    } else if (s.includes('FROM warehouses warehouse'))
      rows = this.active
        ? [{ id: parent.source_warehouse_id }, { id: parent.destination_warehouse_id }]
        : [];
    else if (s.includes('FROM stock_locations location'))
      rows = this.locationActive ? [{ id: q.parameters[1] }] : [];
    else if (s.includes('SELECT id FROM stock_locations'))
      rows = [
        {
          id:
            s.includes('location_type=') && q.parameters.includes('QUARANTINE')
              ? quarantine
              : transit,
        },
      ];
    else if (s.includes('FROM product_skus')) rows = [{ id: unit }];
    else if (s.includes('SELECT remaining>=')) rows = [{ sufficient: true }];
    else if (s.includes('SELECT ('))
      rows = [
        { ok: true, physical: this.receiptOnlyShortage ? '0.0000' : '1.0000', accounted: '1.0000' },
      ];
    else if (s.includes('FROM stock_reservations'))
      rows = [{ remaining: '2.0000', sufficient: true }];
    else if (/^(INSERT|UPDATE|DELETE)\b/u.test(s.trim())) {
      this.writes.push(q);
      throw stop;
    } else throw new Error('Unsupported scripted query: ' + s.slice(0, 100));
    return { rows: rows as R[] };
  }
  streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('No streaming');
  }
}
const databases: Kysely<DatabaseSchema>[] = [];
function fixture() {
  const b = new Boundary(),
    db = new Kysely<DatabaseSchema>({
      dialect: {
        createDriver: () => b,
        createAdapter: () => new PostgresAdapter(),
        createQueryCompiler: () => new PostgresQueryCompiler(),
        createIntrospector: (k) => new PostgresIntrospector(k),
      },
    });
  databases.push(db);
  const access = new AccessPolicyService(db as Database);
  vi.spyOn(access, 'hasPermission').mockImplementation(async () => b.permissionAllowed);
  vi.spyOn(access, 'scopes').mockImplementation(async () => [
    {
      source: 'USER' as const,
      source_id: actor.userId,
      scope_type: 'COMPANY' as const,
      scope_id: actor.companyId,
      effect: b.scopeAllowed ? ('ALLOW' as const) : ('DENY' as const),
    },
  ]);
  const post = vi.fn(async () => {
    b.postingCalls++;
    throw stop;
  });
  const posting = {
    postTransferPairsWithinTransaction: post,
    postBatchWithinTransaction: post,
  } as unknown as InventoryPostingService;
  const service = new StockTransferService(
    db as Database,
    access,
    {} as ApprovalRequestService,
    posting,
    {} as AuditService,
    {} as IdempotencyService,
    {} as OutboxService,
  );
  const internals = service as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const [name, value] of Object.entries({
    lockDomain: parent,
    lines: [line],
    baseSkuUnit: unit,
  }))
    vi.spyOn(internals, name).mockResolvedValue(value);
  vi.spyOn(internals, 'claim').mockImplementation(async () => ({
    replay: b.replay,
    id: id(30),
    responseJson: { id: parent.id, status: 'SYNTHETIC_ORIGINAL_RECEIPT' },
  }));
  vi.spyOn(internals, 'systemLocation').mockImplementation(async (...args) =>
    args[2] === 'IN_TRANSIT' ? transit : quarantine,
  );
  const adapter = new StockTransferDiscrepancyApprovalAdapter(
    new ApprovalSubjectAdapterRegistry(),
    access,
    posting,
  );
  vi.spyOn(adapter as unknown as { row: () => Promise<unknown> }, 'row').mockImplementation(
    async () => ({ ...discrepancy, category: b.discrepancyCategory }),
  );
  const run = (mode: 'dispatch' | 'receipt' | 'discrepancy') => {
    if (mode === 'dispatch')
      return service.dispatch(actor, 'synthetic-dispatch', parent.id, 1, {
        dispatch_id: id(31),
        lines: [{ line_id: line.id, quantity_base: '1.0000' }],
      });
    if (mode === 'receipt') {
      parent.status = 'IN_TRANSIT';
      return service.receive(actor, 'synthetic-receipt', parent.id, 1, {
        receipt_id: id(32),
        lines: [
          {
            line_id: line.id,
            accepted_qty_base: b.receiptOnlyShortage || b.receiptDamaged ? '0.0000' : '1.0000',
            damaged_qty_base: b.receiptDamaged ? '1.0000' : '0.0000',
            shortage_qty_base: b.receiptOnlyShortage ? '1.0000' : '0.0000',
          },
        ],
      });
    }
    return db.transaction().execute(async (transaction) => {
      const context: ApprovalAdapterContext = {
        transaction,
        actor,
        actionCode: TRANSFER_DISCREPANCY_ACTION,
        subjectId: discrepancy.id,
        subject: {
          companyId: actor.companyId,
          versionNo: 1,
          scope: {
            scopeType: 'WAREHOUSE',
            scopeId: parent.source_warehouse_id,
            branchId: parent.source_branch_id,
            warehouseId: parent.source_warehouse_id,
          },
          data: discrepancy,
        },
      };
      await adapter.acquireSubjectLock(context);
      return adapter.activateApprovedProposal(
        context,
        {
          discrepancy_id: discrepancy.id,
          category: b.discrepancyCategory,
          quantity_base: discrepancy.quantity_base,
          resolution_code:
            b.discrepancyCategory === 'SHORT_RECEIPT'
              ? 'CONFIRM_SHORTAGE'
              : ['OVER_RECEIPT', 'WRONG_ITEM'].includes(b.discrepancyCategory)
                ? 'ACCEPT_TO_QUARANTINE'
                : 'RECORD_DISPOSITION',
        },
        1,
      );
    });
  };
  return { b, run };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
  vi.restoreAllMocks();
  parent.status = 'APPROVED';
});
describe('AC-TRF-01-02/04/05 organization barrier, scripted boundary only', () => {
  it.each(['dispatch', 'receipt', 'discrepancy'] as const)(
    'repro: %s rejects unavailable organization before a write',
    async (mode) => {
      const f = fixture();
      await expect(f.run(mode)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      expect(f.b.writes).toHaveLength(0);
      expect(f.b.postingCalls).toBe(0);
    },
  );
  it.each([
    ['dispatch', 'warehouse'],
    ['receipt', 'location'],
    ['discrepancy', 'warehouse'],
    ['discrepancy', 'location'],
  ] as const)('rejects %s after %s changes while waiting at the barrier', async (mode, change) => {
    const f = fixture();
    f.b.active = true;
    f.b.changeAtBarrier = change;
    await expect(f.run(mode)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect(f.b.writes).toHaveLength(0);
    expect(f.b.postingCalls).toBe(0);
  });
  it.each(['dispatch', 'receipt', 'discrepancy'] as const)(
    'rechecks current permission for %s after waiting',
    async (mode) => {
      const f = fixture();
      f.b.active = true;
      f.b.changeAtBarrier = 'permission';
      await expect(f.run(mode)).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
      expect(f.b.writes).toHaveLength(0);
      expect(f.b.postingCalls).toBe(0);
    },
  );
  it.each(['dispatch', 'receipt', 'discrepancy'] as const)(
    'rechecks current scope for %s after waiting',
    async (mode) => {
      const f = fixture();
      f.b.active = true;
      f.b.changeAtBarrier = 'scope';
      await expect(f.run(mode)).rejects.toMatchObject({ status: 403, code: 'SCOPE_FORBIDDEN' });
      expect(f.b.writes).toHaveLength(0);
      expect(f.b.postingCalls).toBe(0);
    },
  );
  it.each(['dispatch', 'receipt', 'discrepancy'] as const)(
    'admits %s only after balance locks, ordered endpoint barriers, and shared active-reference reads',
    async (mode) => {
      const f = fixture();
      f.b.active = true;
      await expect(f.run(mode)).rejects.toBe(stop);
      const locks = f.b.queries
        .filter((q) => q.sql.includes('pg_advisory_xact_lock'))
        .map((q) => String(q.parameters[0]));
      const balance = locks.filter((k) => k.startsWith('inventory-balance:'));
      const warehouse = locks.filter((k) => k.startsWith('inventory-warehouse:'));
      expect(balance.length).toBeGreaterThan(0);
      expect(balance).toEqual([...new Set(balance)].sort());
      expect(warehouse).toEqual(
        [parent.destination_warehouse_id, parent.source_warehouse_id]
          .sort()
          .map((k) => `inventory-warehouse:${actor.companyId}:${k}`),
      );
      expect(locks.indexOf(balance[balance.length - 1]!)).toBeLessThan(
        locks.indexOf(warehouse[0]!),
      );
      const parents = f.b.queries.find((q) => q.sql.includes('FROM warehouses warehouse'))!;
      expect(parents.sql).toContain('FOR SHARE OF warehouse,branch');
      expect(parents.sql).toContain('branch.active=true');
      expect(parents.parameters).toContain(actor.companyId);
      const locations = f.b.queries.filter((q) => q.sql.includes('FROM stock_locations location'));
      expect(locations.length).toBeGreaterThan(0);
      for (const q of locations) {
        expect(q.sql).toContain('FOR SHARE OF location');
        expect(q.sql).toContain('location.active=true');
        expect(q.parameters[0]).toBe(actor.companyId);
      }
      expect(f.b.writes.length + f.b.postingCalls).toBe(1); // Stop at first modeled write, no commit assertion.
    },
  );
  it.each(['receipt', 'discrepancy'] as const)(
    'still guards %s when it has no inventory posting lines',
    async (mode) => {
      const f = fixture();
      f.b.receiptOnlyShortage = true;
      f.b.discrepancyCategory = 'DAMAGED';
      await expect(f.run(mode)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      const keys = f.b.queries
        .filter((q) => q.sql.includes('pg_advisory_xact_lock'))
        .map((q) => String(q.parameters[0]));
      expect(keys.filter((k) => k.startsWith('inventory-warehouse:'))).toHaveLength(2);
      expect(keys.some((k) => k.startsWith('inventory-balance:'))).toBe(false);
      expect(f.b.writes).toHaveLength(0);
      expect(f.b.postingCalls).toBe(0);
    },
  );
  it.each(['dispatch', 'receipt'] as const)(
    'keeps the existing %s idempotency replay free of new business writes',
    async (mode) => {
      const f = fixture();
      f.b.replay = true;
      await expect(f.run(mode)).resolves.toEqual({
        id: parent.id,
        status: 'SYNTHETIC_ORIGINAL_RECEIPT',
      });
      expect(f.b.queries).toHaveLength(0);
      expect(f.b.writes).toHaveLength(0);
      expect(f.b.postingCalls).toBe(0);
    },
  );
  it.each(['damagedReceipt', 'OVER_RECEIPT', 'WRONG_ITEM'] as const)(
    'keeps %s quarantine within canonical company/destination scope',
    async (mode) => {
      const f = fixture();
      f.b.active = true;
      f.b.receiptDamaged = mode === 'damagedReceipt';
      if (mode !== 'damagedReceipt') f.b.discrepancyCategory = mode;
      await expect(f.run(mode === 'damagedReceipt' ? 'receipt' : 'discrepancy')).rejects.toBe(stop);
      const query = f.b.queries.find(
        (q) => q.sql.includes('FROM stock_locations location') && q.parameters[1] === quarantine,
      )!;
      expect(query.sql).toContain("location.location_type='QUARANTINE'");
      expect(query.sql).toContain('location.branch_id IS NULL OR location.branch_id=');
      expect(query.parameters).toContain(parent.destination_branch_id);
      expect(query.parameters).not.toContain(parent.source_branch_id);
      expect(f.b.writes.length + f.b.postingCalls).toBe(1);
    },
  );
});
