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
import type { DatabaseSchema } from '@tbpsr/database';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import type { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import type { AuditService } from '../../src/modules/audit/audit.service.js';
import type { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { PurchasingKernel } from '../../src/modules/purchasing/purchasing-kernel.service.js';
import { SupplierInvoiceService } from '../../src/modules/purchasing/supplier-invoice.service.js';
import {
  GoodsReceiptService,
  type ReceiptLine,
  type ReceiptRow,
} from '../../src/modules/purchasing/goods-receipt.service.js';
import type { PurchaseOrderService } from '../../src/modules/purchasing/purchase-order.service.js';
import type { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import type { ApprovalRequestService } from '../../src/modules/approvals/approval-request.service.js';
import type { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';

const id = (n: number) => `bd000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  requestId: id(4),
  securityEpoch: 1,
};
const branch = id(5),
  warehouse = id(6),
  supplier = id(7),
  invoice = id(8);
const original = { id: invoice, status: 'DRAFT', original_amount: '6.00' };
const firstWrite = new Error('FIRST_INVOICE_WRITE');
const busy = () => Object.assign(new Error('SCRIPTED_PARENT_BUSY'), { code: '55P03' });
function receipt(n: number, wh = warehouse): ReceiptRow {
  return {
    id: id(n),
    company_id: actor.companyId,
    branch_id: branch,
    warehouse_id: wh,
    supplier_id: supplier,
    purchase_order_id: null,
    status: 'POSTED',
    version_no: 1,
    approval_request_id: null,
    inventory_posting_id: id(70),
    receipt_type: 'NON_ORDER',
  };
}
function line(r: ReceiptRow, n: number): ReceiptLine {
  return {
    id: id(n),
    goods_receipt_id: r.id,
    purchase_order_item_id: null,
    sku_id: id(71),
    sku_unit_id: id(72),
    stock_location_id: id(73),
    accepted_qty_base: '10.0000',
    rejected_qty_base: '0.0000',
    received_qty_base: '10.0000',
    unit_cost: '3.00',
    batch_no: null,
    expiry_date: null,
    condition: 'GOOD',
  };
}
// Real Kysely compilation, no SQL engine: row/lock outcomes and transaction receipts are modeled.
class Boundary implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  writes: CompiledQuery[] = [];
  events: string[] = [];
  receipts = [receipt(10)];
  lines = [line(this.receipts[0]!, 20)];
  warehouseActive = true;
  branchActive = true;
  parentDeleted = false;
  raceAtParent = false;
  parentBranch = branch;
  parentError: Error | null = null;
  permission = true;
  scope = true;
  actorActive = true;
  revokeAtParent: 'permission' | 'scope' | null = null;
  replay = false;
  stopAtWrite = true;
  held = new Set<string>();
  async init() {}
  async acquireConnection() {
    return this;
  }
  async releaseConnection() {}
  async destroy() {}
  async beginTransaction() {
    this.events.push('BEGIN');
  }
  async commitTransaction() {
    this.held.clear();
    this.events.push('COMMIT');
  }
  async rollbackTransaction() {
    this.held.clear();
    this.events.push('ROLLBACK');
  }
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(q);
    const s = q.sql;
    let rows: unknown[] = [];
    if (s.includes('FROM users u JOIN user_sessions')) {
      this.events.push('ACTOR');
      rows = this.actorActive ? [{ id: actor.userId }] : [];
    } else if (s.includes('SELECT DISTINCT r.branch_id,r.warehouse_id')) {
      this.events.push('CONTEXTS');
      rows = [
        ...new Map(
          this.receipts.map((r) => [
            r.warehouse_id,
            {
              branch_id: r.branch_id,
              warehouse_id: r.warehouse_id,
            },
          ]),
        ).values(),
      ].sort((a, b) => a.warehouse_id.localeCompare(b.warehouse_id));
    } else if (s.includes('SELECT DISTINCT r.id,r.purchase_order_id')) {
      rows = this.receipts.map((r) => ({ id: r.id, purchase_order_id: r.purchase_order_id }));
    } else if (s.includes('FROM goods_receipts WHERE')) {
      if (s.includes('FOR UPDATE')) this.events.push('RECEIPT_LOCK');
      rows = this.receipts.filter((r) => r.id === q.parameters[1]);
    } else if (s.includes('FROM stock_opnames')) rows = [];
    else if (s.includes('FROM warehouses w JOIN branches b')) {
      this.events.push('PARENT');
      if (this.parentError) throw this.parentError;
      if (this.raceAtParent) this.warehouseActive = false;
      if (this.revokeAtParent === 'permission') this.permission = false;
      if (this.revokeAtParent === 'scope') this.scope = false;
      if (this.warehouseActive && this.branchActive && !this.parentDeleted) {
        rows = [{ branch_id: this.parentBranch }];
        this.held.add(q.parameters[1] as string);
      }
    } else if (s.includes('SELECT goods_receipt_id FROM goods_receipt_items')) {
      rows = this.lines
        .filter((l) => l.id === q.parameters[1])
        .map((l) => ({ goods_receipt_id: l.goods_receipt_id }));
    } else if (s.includes('SELECT * FROM goods_receipt_items')) {
      rows = this.lines.filter((l) => l.goods_receipt_id === q.parameters[1]);
    } else if (s.includes('coalesce(sum(qty_base),0)')) rows = [{ qty: '0.0000' }];
    else if (s.startsWith('SELECT * FROM supplier_invoices')) {
      rows = [{ ...original, company_id: actor.companyId, branch_id: branch }];
    } else if (s.startsWith('SELECT * FROM supplier_invoice_items')) rows = [];
    else if (s.includes('FROM payable_ledger')) rows = [{ b: '0' }];
    else if (/^(INSERT|UPDATE|DELETE)\b/u.test(s.trim())) {
      this.writes.push(q);
      this.events.push('WRITE');
      if (this.stopAtWrite) throw firstWrite;
    } else throw new Error('Unsupported scripted query: ' + s.slice(0, 100));
    return { rows: rows as R[] };
  }
  streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('No streaming');
  }
}
const databases: Kysely<DatabaseSchema>[] = [];
function fixture() {
  const b = new Boundary();
  const db = new Kysely<DatabaseSchema>({
    dialect: {
      createDriver: () => b,
      createAdapter: () => new PostgresAdapter(),
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createIntrospector: (k) => new PostgresIntrospector(k),
    },
  });
  databases.push(db);
  const access = new AccessPolicyService(db);
  vi.spyOn(access, 'hasPermission').mockImplementation(async () => b.permission);
  vi.spyOn(access, 'scopes').mockImplementation(async () =>
    b.receipts.map((r) => ({
      source: 'USER' as const,
      source_id: actor.userId,
      scope_type: 'WAREHOUSE' as const,
      scope_id: r.warehouse_id,
      effect: b.scope ? ('ALLOW' as const) : ('DENY' as const),
    })),
  );
  const idem = {
    requestHash: vi.fn((v: unknown) => JSON.stringify(v)),
    claim: vi.fn(async () => {
      b.events.push('CLAIM');
      return { id: id(80), replay: b.replay, responseJson: original };
    }),
    complete: vi.fn(async () => {
      b.events.push('COMPLETE');
    }),
  };
  const kernel = new PurchasingKernel(
    db,
    access,
    idem as unknown as IdempotencyService,
    {} as AuditService,
    {} as OutboxService,
  );
  const evidence = vi.spyOn(kernel, 'evidence').mockImplementation(async () => {
    b.events.push('EVIDENCE');
  });
  const receipts = new GoodsReceiptService(
    kernel,
    {} as PurchaseOrderService,
    {} as DocumentNumberService,
    {} as ApprovalRequestService,
    {} as InventoryPostingService,
  );
  vi.spyOn(receipts, 'remaining').mockResolvedValue('10.0000');
  const service = new SupplierInvoiceService(kernel, receipts, {} as ApprovalRequestService);
  const input = () => ({
    supplier_id: supplier,
    purchase_order_id: null,
    branch_id: branch,
    supplier_invoice_no: 'SYNTHETIC-ONLY',
    invoice_date: '2026-11-05',
    due_date: '2026-11-05',
    lines: b.lines.map((l) => ({
      goods_receipt_item_id: l.id,
      qty_base: '2',
      unit_price: '3.00',
      tax_amount: '0',
      description: 'Synthetic',
    })),
  });
  const run = () => service.create(actor, 'original-invoice-intent', input());
  return { b, db, service, kernel, idem, evidence, input, run };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.destroy()));
  vi.restoreAllMocks();
});
describe('Profile MASTER / PUR-11 / AC-GEN-003/004/009 fresh invoice vs historical GR, fake SQL only', () => {
  it.each(['warehouse', 'branch', 'race'] as const)(
    'repro: new DRAFT rejects %s inactivity before invoice write',
    async (kind) => {
      const f = fixture();
      if (kind === 'warehouse') f.b.warehouseActive = false;
      if (kind === 'branch') f.b.branchActive = false;
      if (kind === 'race') f.b.raceAtParent = true;
      await expect(f.run()).rejects.toMatchObject({ status: 404, code: 'RESOURCE_NOT_FOUND' });
      expect(f.b.writes).toHaveLength(0);
      expect(f.idem.complete).not.toHaveBeenCalled();
      expect(f.b.events.at(-1)).toBe('ROLLBACK');
    },
  );
  it('locks tenant-bound active parents after receiving locks, before the first modeled write', async () => {
    const f = fixture();
    await expect(f.run()).rejects.toBe(firstWrite);
    const q = f.b.queries.find((q) => q.sql.includes('FROM warehouses w JOIN branches b'))!;
    expect(q.sql).toContain(
      'w.active AND w.deleted_at IS NULL AND b.active AND b.deleted_at IS NULL',
    );
    expect(q.sql).toContain('FOR SHARE OF w,b NOWAIT');
    expect(q.parameters).toEqual([actor.companyId, warehouse]);
    expect(f.b.events.indexOf('ACTOR')).toBeLessThan(f.b.events.indexOf('CLAIM'));
    expect(f.b.events.indexOf('RECEIPT_LOCK')).toBeLessThan(f.b.events.indexOf('PARENT'));
    expect(f.b.events.indexOf('PARENT')).toBeLessThan(f.b.events.indexOf('WRITE'));
    expect(f.b.writes[0]!.sql).toContain('INSERT INTO supplier_invoices');
    expect(f.b.events.at(-1)).toBe('ROLLBACK');
    expect(f.b.held.size).toBe(0);
  });
  it('locks unique warehouses in stable order independent of submitted receipt lines', async () => {
    const f = fixture();
    f.b.receipts = [receipt(11, id(9)), receipt(10), receipt(12)];
    f.b.lines = f.b.receipts.map((r, i) => line(r, 20 + i));
    await expect(f.run()).rejects.toBe(firstWrite);
    const contexts = f.b.queries.filter((q) => q.sql.includes('ORDER BY r.warehouse_id'));
    expect(contexts).toHaveLength(1);
    const parents = f.b.queries.filter((q) => q.sql.includes('FROM warehouses w JOIN branches b'));
    expect(parents.map((q) => q.parameters[1])).toEqual([warehouse, id(9)]);
  });
  it('rejects parent branch drift instead of rebinding historical receiving', async () => {
    const f = fixture();
    f.b.parentBranch = id(90);
    await expect(f.run()).rejects.toMatchObject({ status: 409, code: 'STATE_CONFLICT' });
    expect(f.b.writes).toHaveLength(0);
  });
  it('rejects soft-deleted historical organization on fresh creation', async () => {
    const f = fixture();
    f.b.parentDeleted = true;
    await expect(f.run()).rejects.toMatchObject({ status: 404, code: 'RESOURCE_NOT_FOUND' });
    expect(f.b.writes).toHaveLength(0);
  });
  it('parent contention aborts once without retry or completing the idempotency claim', async () => {
    const f = fixture();
    f.b.parentError = busy();
    await expect(f.run()).rejects.toMatchObject({
      status: 409,
      code: 'STATE_CONFLICT',
      retryable: false,
    });
    expect(f.b.events.filter((e) => e === 'PARENT')).toHaveLength(1);
    expect(f.b.writes).toHaveLength(0);
    expect(f.idem.complete).not.toHaveBeenCalled();
    expect(f.b.events.at(-1)).toBe('ROLLBACK');
  });
  it('propagates unknown database failure and rolls back, without retry', async () => {
    const f = fixture();
    const error = new Error('SCRIPTED_DATABASE_FAILURE');
    f.b.parentError = error;
    await expect(f.run()).rejects.toBe(error);
    expect(f.b.events.filter((e) => e === 'PARENT')).toHaveLength(1);
    expect(f.b.events.at(-1)).toBe('ROLLBACK');
  });
  it.each(['permission', 'scope'] as const)('rereads %s after parent acquisition', async (kind) => {
    const f = fixture();
    f.b.revokeAtParent = kind;
    await expect(f.run()).rejects.toMatchObject({
      status: 403,
      code: kind === 'scope' ? 'SCOPE_FORBIDDEN' : 'FORBIDDEN',
    });
    expect(f.b.writes).toHaveLength(0);
  });
  it('replays the original receipt after deactivation without requiring new active usage', async () => {
    const f = fixture();
    f.b.replay = true;
    f.b.warehouseActive = false;
    f.b.branchActive = false;
    expect(await f.run()).toEqual(original);
    expect(f.b.events).not.toContain('RECEIPT_LOCK');
    expect(f.b.events).not.toContain('PARENT');
    expect(f.b.writes).toHaveLength(0);
    expect(f.evidence).not.toHaveBeenCalled();
    expect(f.idem.complete).not.toHaveBeenCalled();
    expect(f.idem.requestHash).toHaveBeenCalledWith({ actor_id: actor.userId, input: f.input() });
    expect(f.b.events.at(-1)).toBe('COMMIT');
  });
  it.each(['permission', 'scope', 'session'] as const)(
    'historical replay still rejects revoked %s before claim',
    async (kind) => {
      const f = fixture();
      f.b.replay = true;
      if (kind === 'permission') f.b.permission = false;
      if (kind === 'scope') f.b.scope = false;
      if (kind === 'session') f.b.actorActive = false;
      await expect(f.run()).rejects.toMatchObject({ status: kind === 'session' ? 401 : 403 });
      expect(f.idem.claim).not.toHaveBeenCalled();
      expect(f.b.writes).toHaveLength(0);
    },
  );
  it('historical detail remains readable with current authority and no active-master requirement', async () => {
    const f = fixture();
    f.b.warehouseActive = false;
    f.b.branchActive = false;
    expect((await f.service.detail(actor, invoice)).id).toBe(invoice);
    expect(f.b.events).not.toContain('PARENT');
    expect(f.b.writes).toHaveLength(0);
  });
  it('active fresh draft retains exact amount/snapshot, canonical evidence and idempotency completion', async () => {
    const f = fixture();
    f.b.stopAtWrite = false;
    const result = await f.run();
    expect(result).toMatchObject({
      status: 'DRAFT',
      match_status: 'MISMATCH',
      original_amount: '6.00',
      finance_dependency: 'AVAILABLE',
    });
    expect(result.match_facts_json).toMatchObject([
      {
        goods_receipt_id: id(10),
        goods_receipt_item_id: id(20),
        prior_invoiced_qty_base: '0.0000',
        net_receivable_qty_base: '10.0000',
      },
    ]);
    expect(f.b.writes).toHaveLength(2);
    expect(f.b.writes.every((q) => /INSERT INTO supplier_invoice(s|_items)\(/u.test(q.sql))).toBe(
      true,
    );
    expect(f.evidence).toHaveBeenCalledOnce();
    expect(f.idem.complete).toHaveBeenCalledOnce();
    expect(f.b.events.slice(-3)).toEqual(['EVIDENCE', 'COMPLETE', 'COMMIT']);
    expect(f.b.held.size).toBe(0);
  });
});
