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
import type { ApprovalAdapterContext } from '../../src/modules/approvals/approval-subject-adapter.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import {
  StockTransferApprovalAdapter,
  STOCK_TRANSFER_ACTION,
} from '../../src/modules/inventory/stock-transfer-approval.adapter.js';

const id = (n: number) => `b5000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 1,
  requestId: id(20),
};
const before = {
  id: id(4),
  company_id: actor.companyId,
  source_branch_id: id(8),
  source_warehouse_id: id(9),
  destination_branch_id: id(7),
  destination_warehouse_id: id(6),
  document_no: 'SYNTHETIC-TRF-1',
  status: 'REQUESTED',
  version_no: 2,
  approval_status: 'PENDING',
};
const line = {
  line_id: id(15),
  sku_id: id(5),
  sku_unit_id: id(16),
  source_stock_location_id: id(13),
  destination_stock_location_id: id(14),
  requested_qty_base: '2.0000',
};
const payload = {
  transfer_id: before.id,
  document_no: before.document_no,
  source_warehouse_id: before.source_warehouse_id,
  destination_warehouse_id: before.destination_warehouse_id,
  lines: [line],
};
// Scripted SQL boundary only. No PostgreSQL, native process, filesystem storage or network.
class Boundary implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  warehouseActive = true;
  locationActive = true;
  scopeAllowed = true;
  sufficient = true;
  linesMatch = true;
  change: 'warehouse' | 'location' | 'scope' | null = null;
  writes: CompiledQuery[] = [];
  missingHeader = false;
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
      if (String(q.parameters[0]).startsWith('inventory-balance:')) {
        if (this.change === 'warehouse') this.warehouseActive = false;
        if (this.change === 'location') this.locationActive = false;
        if (this.change === 'scope') this.scopeAllowed = false;
      }
    } else if (s.includes('FROM stock_transfers transfer'))
      rows = this.missingHeader ? [] : [before];
    else if (s.includes('FROM warehouses warehouse'))
      rows = this.warehouseActive
        ? [{ id: before.source_warehouse_id }, { id: before.destination_warehouse_id }]
        : [{ id: before.source_warehouse_id }];
    else if (s.includes('JOIN stock_locations source'))
      rows = this.locationActive ? [{ line_id: line.line_id }] : [];
    else if (s.includes('FROM stock_transfer_items'))
      rows = [
        { ...line, requested_qty_base: this.linesMatch ? line.requested_qty_base : '3.0000' },
      ];
    else if (s.includes('SELECT available_qty::text'))
      rows = [{ available_qty: '10.0000', sufficient: this.sufficient }];
    else if (
      s.includes('INSERT INTO stock_reservations') ||
      s.includes('UPDATE stock_balances') ||
      s.includes('UPDATE stock_transfers')
    ) {
      if (!this.warehouseActive || !this.locationActive || !this.scopeAllowed)
        throw new Error('UNSAFE_RESERVATION_WRITE_REACHED');
      this.writes.push(q);
      if (s.includes('UPDATE stock_transfers'))
        rows = [{ ...before, status: 'APPROVED', version_no: 3, approval_status: null }];
    } else throw new Error('Unsupported fixture query');
    return { rows: structuredClone(rows) as R[] };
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
  const access = new AccessPolicyService(db);
  const scopes = vi.spyOn(access, 'scopes').mockImplementation(async () => [
    {
      source: 'USER' as const,
      source_id: actor.userId,
      scope_type: 'COMPANY' as const,
      scope_id: actor.companyId,
      effect: b.scopeAllowed ? ('ALLOW' as const) : ('DENY' as const),
    },
  ]);
  const adapter = new StockTransferApprovalAdapter(new ApprovalSubjectAdapterRegistry(), access);
  const context = (transaction: ApprovalAdapterContext['transaction']): ApprovalAdapterContext => ({
    transaction,
    actor,
    actionCode: STOCK_TRANSFER_ACTION,
    subjectId: before.id,
    subject: {
      companyId: actor.companyId,
      versionNo: 1,
      scope: {
        scopeType: 'WAREHOUSE',
        scopeId: before.source_warehouse_id,
        branchId: before.source_branch_id,
        warehouseId: before.source_warehouse_id,
      },
      data: before,
    },
  });
  return {
    b,
    scopes,
    run: () =>
      db.transaction().execute((trx) => adapter.activateApprovedProposal(context(trx), payload, 1)),
  };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
  vi.restoreAllMocks();
});
describe('DEC-F2A5-02 / BR-02.03 reservation lifecycle, synthetic SQL boundary', () => {
  it.each(['warehouse', 'location'] as const)(
    'rejects a %s becoming inactive while waiting before any reservation effect',
    async (change) => {
      const f = fixture();
      f.b.change = change;
      await expect(f.run()).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      expect(f.b.writes).toHaveLength(0);
    },
  );
  it('rechecks current source/destination scope after the barrier', async () => {
    const f = fixture();
    f.b.change = 'scope';
    await expect(f.run()).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
    expect(f.b.writes).toHaveLength(0);
    expect(f.scopes).toHaveBeenCalled();
  });
  it('locks canonical warehouse keys in order, holds active parent/location evidence, and preserves reservation/event contract', async () => {
    const f = fixture(),
      result = await f.run();
    const keys = f.b.queries
      .filter((q) => q.sql.includes('pg_advisory'))
      .map((q) => q.parameters[0]);
    expect(keys).toEqual([
      `inventory-balance:${actor.companyId}:${line.source_stock_location_id}:${line.sku_id}`,
      `inventory-warehouse:${actor.companyId}:${before.destination_warehouse_id}`,
      `inventory-warehouse:${actor.companyId}:${before.source_warehouse_id}`,
    ]);
    const parents = f.b.queries.find((q) => q.sql.includes('FROM warehouses warehouse'))!;
    expect(parents.sql).toContain('FOR SHARE OF warehouse,branch');
    expect(parents.parameters).toContain(actor.companyId);
    expect(parents.parameters).toContain(before.source_branch_id);
    expect(parents.parameters).toContain(before.destination_branch_id);
    const locations = f.b.queries.find((q) => q.sql.includes('JOIN stock_locations source'))!;
    expect(locations.sql).toContain('FOR SHARE OF source,destination');
    expect(locations.sql).toContain("location_type='WAREHOUSE'");
    expect(f.b.writes.filter((q) => q.sql.includes('INSERT INTO stock_reservations'))).toHaveLength(
      1,
    );
    expect(f.b.writes.some((q) => q.sql.includes('inventory_ledger'))).toBe(false);
    expect(result.safeResult).toMatchObject({
      transfer_id: before.id,
      status: 'APPROVED',
      reservation_count: 1,
      version_no: 3,
    });
    expect(result.event.eventType).toBe('transfer.approved');
    expect(result.audit.action).toBe('inventory.transfer.approved');
  });
  it.each(['insufficient', 'changedLines', 'missingHeader'] as const)(
    'retains the existing %s refusal without partial modeled reservation effects',
    async (mode) => {
      const f = fixture();
      if (mode === 'insufficient') f.b.sufficient = false;
      if (mode === 'changedLines') f.b.linesMatch = false;
      if (mode === 'missingHeader') f.b.missingHeader = true;
      await expect(f.run()).rejects.toMatchObject({
        code: mode === 'changedLines' ? 'VERSION_CONFLICT' : 'STATE_CONFLICT',
      });
      expect(f.b.writes).toHaveLength(0);
    },
  );
});
