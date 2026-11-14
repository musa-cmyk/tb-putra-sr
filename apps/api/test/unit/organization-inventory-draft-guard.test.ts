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
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { StockAdjustmentService } from '../../src/modules/inventory/stock-adjustment.service.js';
import { StockOpnameService } from '../../src/modules/inventory/stock-opname.service.js';
import type { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import type { ApprovalRequestService } from '../../src/modules/approvals/approval-request.service.js';
import type { AuditService } from '../../src/modules/audit/audit.service.js';
import type { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import type { OutboxService } from '../../src/modules/outbox/outbox.service.js';

const id = (n: number) => `ba000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  requestId: id(4),
  securityEpoch: 1,
};
const warehouse = id(5),
  branch = id(6),
  location = id(7),
  sku = id(8),
  unit = id(9),
  reason = id(10);
const line = { sku_id: sku, stock_location_id: location, sku_unit_id: unit, quantity_delta: '2' };
const modes = ['adjustment', 'opname'] as const;
type Mode = (typeof modes)[number];
const firstWrite = new Error('FIRST_INVENTORY_DOCUMENT_WRITE'),
  busy = () => Object.assign(new Error('SCRIPTED_BUSY'), { code: '55P03' });
// No SQL engine. Reads/lock-wait outcomes are scripted; writes stop at the first sentinel.
class Boundary implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  writes: CompiledQuery[] = [];
  events: string[] = [];
  warehouseActive = true;
  locationActive = true;
  actorActive = true;
  permission = true;
  scope = true;
  raceWarehouse = true;
  raceLocation = false;
  actorBusy = false;
  parentBusy = false;
  locationBusy = false;
  barrierAvailable = true;
  revokeAtParent: 'permission' | 'scope' | null = null;
  changeBranchAtLock = false;
  currentBranch = branch;
  replay = false;
  unlockedWarehouseReads = 0;
  actorHeld = false;
  parentHeld = false;
  locationHeld = false;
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
    this.clear();
    this.events.push('COMMIT');
  }
  async rollbackTransaction() {
    this.clear();
    this.events.push('ROLLBACK');
  }
  private clear() {
    this.actorHeld = false;
    this.parentHeld = false;
    this.locationHeld = false;
  }
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(q);
    const s = q.sql;
    let rows: unknown[] = [];
    if (s.includes('FROM users')) {
      this.events.push('ACTOR');
      if (this.actorBusy) throw busy();
      if (this.actorActive) {
        rows = [{ id: actor.userId }];
        this.actorHeld = true;
      }
    } else if (s.includes('FROM warehouses warehouse')) {
      if (s.includes('FOR SHARE')) {
        this.events.push('PARENT');
        if (this.parentBusy) throw busy();
        if (this.raceWarehouse) this.warehouseActive = false;
        if (this.changeBranchAtLock) this.currentBranch = id(99);
        if (this.revokeAtParent === 'permission') this.permission = false;
        if (this.revokeAtParent === 'scope') this.scope = false;
        if (this.warehouseActive) {
          rows = [{ branch_id: this.currentBranch }];
          this.parentHeld = true;
        }
      } else {
        this.unlockedWarehouseReads++;
        rows = this.warehouseActive ? [{ branch_id: this.currentBranch }] : [];
        if (this.raceWarehouse && this.unlockedWarehouseReads === 2) this.warehouseActive = false;
      }
    } else if (s.includes('pg_try_advisory_xact_lock')) {
      this.events.push('BARRIER');
      rows = [{ locked: this.barrierAvailable }];
    } else if (s.includes('pg_advisory_xact_lock')) this.events.push('LEGACY_BARRIER');
    else if (s.includes('FROM reason_codes')) rows = [{ valid: true }];
    else if (s.includes('FROM product_skus sku')) {
      const locking = s.includes('FOR SHARE OF location');
      if (locking) {
        this.events.push('LOCATION');
        if (this.locationBusy) throw busy();
        if (this.raceLocation) this.locationActive = false;
      }
      if (this.locationActive) {
        rows = [
          {
            sku_id: sku,
            stock_location_id: location,
            branch_id: this.currentBranch,
            warehouse_id: warehouse,
            conversion_to_base: '1.00000000',
            decimal_scale: 4,
            sku_unit_id: unit,
            qty_balance: '12.0000',
            version_no: 2,
            last_ledger_id: id(11),
          },
        ];
        if (locking) this.locationHeld = true;
      }
      if (!locking && this.raceLocation) this.locationActive = false;
    } else if (s.includes('SELECT now() AS now'))
      rows = [{ now: new Date('2026-11-05T12:00:00Z') }];
    else if (/^(INSERT|UPDATE|DELETE)\b/u.test(s.trim())) {
      this.writes.push(q);
      this.events.push(`FIRST_WRITE:${this.actorHeld}:${this.parentHeld}:${this.locationHeld}`);
      throw firstWrite;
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
  vi.spyOn(access, 'hasPermission').mockImplementation(async () => b.permission);
  vi.spyOn(access, 'scopes').mockImplementation(async () => [
    {
      source: 'USER' as const,
      source_id: actor.userId,
      scope_type: 'COMPANY' as const,
      scope_id: actor.companyId,
      effect: b.scope ? ('ALLOW' as const) : ('DENY' as const),
    },
  ]);
  const idem = {
    requestHash: (v: unknown) => JSON.stringify(v),
    claim: vi.fn(async () => ({
      id: id(12),
      replay: b.replay,
      responseJson: { id: id(13), source: 'ORIGINAL_SYNTHETIC_RECEIPT' },
    })),
  } as unknown as IdempotencyService;
  const args = [
    db as Database,
    access,
    {} as ApprovalRequestService,
    {} as InventoryPostingService,
    {} as AuditService,
    idem,
    {} as OutboxService,
  ] as const;
  const adjustment = new StockAdjustmentService(...args),
    opname = new StockOpnameService(...args);
  const run = (mode: Mode) =>
    mode === 'adjustment'
      ? adjustment.create(actor, 'original-draft-intent', {
          warehouse_id: warehouse,
          adjustment_type: 'MANUAL',
          reason_code_id: reason,
          lines: [line],
        })
      : opname.create(actor, 'original-draft-intent', {
          warehouse_id: warehouse,
          reason_code_id: reason,
          freeze_movement: false,
          lines: [{ sku_id: sku, stock_location_id: location }],
        });
  return { b, db, run, adjustment, opname };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
  vi.restoreAllMocks();
});
describe('PRD-INV-005/006 AC-INV-02/03-02/04/05 inventory document references, synthetic only', () => {
  it.each(modes)(
    'repro: %s cannot create a document after its warehouse becomes inactive',
    async (mode) => {
      const f = fixture();
      await expect(f.run(mode)).rejects.toMatchObject({ status: 404, code: 'RESOURCE_NOT_FOUND' });
      expect(f.b.writes).toHaveLength(0);
    },
  );
  it.each(modes)(
    'repro: %s cannot create a line after its stock location becomes inactive',
    async (mode) => {
      const f = fixture();
      f.b.raceWarehouse = false;
      f.b.raceLocation = true;
      await expect(f.run(mode)).rejects.toMatchObject({ status: 404, code: 'RESOURCE_NOT_FOUND' });
      expect(f.b.writes).toHaveLength(0);
    },
  );
  it.each(modes)(
    '%s holds canonical actor, parent and location references before the first modeled document write',
    async (mode) => {
      const f = fixture();
      f.b.raceWarehouse = false;
      await expect(f.run(mode)).rejects.toBe(firstWrite);
      expect(f.b.events).toContain('FIRST_WRITE:true:true:true');
      expect(f.b.events.indexOf('ACTOR')).toBeLessThan(f.b.events.indexOf('PARENT'));
      expect(f.b.events.indexOf('PARENT')).toBeLessThan(f.b.events.indexOf('LOCATION'));
      const identity = f.b.queries.find((q) => q.sql.includes('FROM users'))!;
      expect(identity.sql).toContain('FOR KEY SHARE NOWAIT');
      expect(identity.parameters).toEqual([actor.companyId, actor.userId]);
      if (mode === 'opname')
        expect(f.b.events.indexOf('BARRIER')).toBeLessThan(f.b.events.indexOf('PARENT'));
      const parent = f.b.queries.find((q) => q.sql.includes('FOR SHARE OF warehouse,branch'))!;
      expect(parent.sql).toContain('NOWAIT');
      expect(parent.parameters).toEqual([actor.companyId, warehouse]);
      const loc = f.b.queries.find((q) => q.sql.includes('FOR SHARE OF location'))!;
      expect(loc.sql).toContain('NOWAIT');
      expect(loc.parameters).toContain(actor.companyId);
      expect(loc.parameters).toContain(warehouse);
      expect(loc.parameters).toContain(location);
      expect(f.b.writes).toHaveLength(1);
      expect(f.b.writes[0]!.sql).toContain(
        mode === 'adjustment' ? 'INSERT INTO stock_adjustments' : 'INSERT INTO stock_opnames',
      );
    },
  );
  it.each(modes)(
    '%s fails fast on actor contention without creating organization references',
    async (mode) => {
      const f = fixture();
      f.b.raceWarehouse = false;
      f.b.actorBusy = true;
      await expect(f.run(mode)).rejects.toMatchObject({
        status: 409,
        code: 'STATE_CONFLICT',
        retryable: false,
      });
      expect(f.b.writes).toHaveLength(0);
      expect(f.b.events).not.toContain('PARENT');
    },
  );
  it.each(modes)('%s fails fast on parent contention', async (mode) => {
    const f = fixture();
    f.b.raceWarehouse = false;
    f.b.parentBusy = true;
    await expect(f.run(mode)).rejects.toMatchObject({
      status: 409,
      code: 'STATE_CONFLICT',
      retryable: false,
    });
    expect(f.b.writes).toHaveLength(0);
  });
  it.each(modes)('%s fails fast on location contention', async (mode) => {
    const f = fixture();
    f.b.raceWarehouse = false;
    f.b.locationBusy = true;
    await expect(f.run(mode)).rejects.toMatchObject({
      status: 409,
      code: 'STATE_CONFLICT',
      retryable: false,
    });
    expect(f.b.writes).toHaveLength(0);
  });
  it('does not hold parent references while waiting on the opname warehouse barrier', async () => {
    const f = fixture();
    f.b.raceWarehouse = false;
    f.b.barrierAvailable = false;
    await expect(f.run('opname')).rejects.toMatchObject({ status: 409, code: 'STATE_CONFLICT' });
    expect(f.b.events).not.toContain('PARENT');
    expect(f.b.writes).toHaveLength(0);
  });
  for (const mode of modes)
    it.each(['permission', 'scope'] as const)(
      `${mode} rechecks %s after the parent lock`,
      async (authority) => {
        const f = fixture();
        f.b.raceWarehouse = false;
        f.b.revokeAtParent = authority;
        await expect(f.run(mode)).rejects.toMatchObject({
          status: 403,
          code: authority === 'permission' ? 'FORBIDDEN' : 'SCOPE_FORBIDDEN',
        });
        expect(f.b.writes).toHaveLength(0);
      },
    );
  it.each(modes)(
    '%s rejects a changed branch binding instead of silently switching its header',
    async (mode) => {
      const f = fixture();
      f.b.raceWarehouse = false;
      f.b.changeBranchAtLock = true;
      await expect(f.run(mode)).rejects.toMatchObject({ status: 409, code: 'STATE_CONFLICT' });
      expect(f.b.writes).toHaveLength(0);
    },
  );
  it.each(modes)(
    '%s preserves original idempotency replay without new document writes or creation locks',
    async (mode) => {
      const f = fixture();
      f.b.replay = true;
      await expect(f.run(mode)).resolves.toEqual({
        id: id(13),
        source: 'ORIGINAL_SYNTHETIC_RECEIPT',
      });
      expect(f.b.writes).toHaveLength(0);
      expect(f.b.events).not.toContain('ACTOR');
    },
  );
  it('keeps legacy adjustment-line validation free of the create-only location lock', async () => {
    const f = fixture();
    f.b.raceWarehouse = false;
    const internal = f.adjustment as unknown as {
      canonicalLines: (
        trx: unknown,
        company: string,
        wh: string,
        lines: (typeof line)[],
      ) => Promise<unknown>;
    };
    await expect(
      f.db
        .transaction()
        .execute((trx) => internal.canonicalLines(trx, actor.companyId, warehouse, [line])),
    ).resolves.toEqual([expect.objectContaining({ qty_delta_base: '2.0000' })]);
    expect(f.b.queries.some((q) => q.sql.includes('FOR SHARE OF location'))).toBe(false);
  });
  it('keeps the existing opname barrier WAIT mode for non-create callers', async () => {
    const f = fixture();
    const internal = f.opname as unknown as {
      lockWarehouse: (trx: unknown, company: string, wh: string) => Promise<void>;
    };
    await f.db
      .transaction()
      .execute((trx) => internal.lockWarehouse(trx, actor.companyId, warehouse));
    expect(f.b.queries).toHaveLength(1);
    expect(f.b.queries[0]!.sql).toContain('pg_advisory_xact_lock');
    expect(f.b.queries[0]!.sql).not.toContain('pg_try_advisory_xact_lock');
  });
});
