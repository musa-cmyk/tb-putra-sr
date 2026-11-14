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
import { StockTransferService } from '../../src/modules/inventory/stock-transfer.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import type { ApprovalRequestService } from '../../src/modules/approvals/approval-request.service.js';
import type { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import type { AuditService } from '../../src/modules/audit/audit.service.js';
import type { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import type { OutboxService } from '../../src/modules/outbox/outbox.service.js';

const id = (n: number) => `bb000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  requestId: id(4),
  securityEpoch: 1,
};
const transfer = id(5),
  destination = id(6),
  destinationBranch = id(7),
  sourceBranch = id(8),
  source = id(9),
  sourceLocation = id(10),
  destinationLocation = id(11),
  sku = id(12),
  unit = id(13),
  reason = id(14);
const line = {
  sku_id: sku,
  sku_unit_id: unit,
  source_stock_location_id: sourceLocation,
  destination_stock_location_id: destinationLocation,
  quantity: '2',
};
const firstWrite = new Error('FIRST_TRANSFER_DRAFT_WRITE');
const busy = () => Object.assign(new Error('SCRIPTED_BUSY'), { code: '55P03' });
const modes = ['create', 'update'] as const;
type Mode = (typeof modes)[number];
// Pure SQL/compiler boundary. Actor/parent/line state changes are scripted, not real locks.
class Boundary implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  writes: CompiledQuery[] = [];
  events: string[] = [];
  parentActive = true;
  locationActive = true;
  raceParent = true;
  raceLocation = false;
  legacyWarehouseReads = 0;
  actorBusy = false;
  parentBusy = false;
  locationBusy = false;
  scope = true;
  permission = true;
  revokeAtParent: 'scope' | 'permission' | null = null;
  changedBranch = false;
  changedConversion = false;
  replay = false;
  version = 1;
  status = 'DRAFT';
  returned = false;
  actorHeld = false;
  parentsHeld = false;
  linesHeld = false;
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
    this.parentsHeld = false;
    this.linesHeld = false;
  }
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(q);
    let rows: unknown[] = [];
    const s = q.sql;
    if (s.includes('FROM stock_transfers')) {
      rows = [
        {
          id: transfer,
          company_id: actor.companyId,
          source_warehouse_id: source,
          source_branch_id: sourceBranch,
          destination_warehouse_id: destination,
          destination_branch_id: destinationBranch,
          status: this.status,
          version_no: this.version,
          approval_request_id: this.status === 'REQUESTED' ? id(20) : null,
        },
      ];
      if (this.raceParent) this.parentActive = false;
    } else if (s.includes('SELECT id,branch_id FROM warehouses')) {
      const wh = q.parameters[1];
      rows = this.parentActive
        ? [{ id: wh, branch_id: wh === source ? sourceBranch : destinationBranch }]
        : [];
      this.legacyWarehouseReads++;
      if (this.raceParent && this.legacyWarehouseReads === 2) this.parentActive = false;
    } else if (s.includes('FROM users')) {
      this.events.push('ACTOR');
      if (this.actorBusy) throw busy();
      rows = [{ id: actor.userId }];
      this.actorHeld = true;
    } else if (s.includes('FROM warehouses warehouse')) {
      this.events.push('PARENTS');
      if (this.parentBusy) throw busy();
      if (this.raceParent) this.parentActive = false;
      if (this.parentActive) {
        rows = [
          { id: destination, branch_id: this.changedBranch ? id(99) : destinationBranch },
          { id: source, branch_id: sourceBranch },
        ];
        this.parentsHeld = true;
      }
      if (this.revokeAtParent === 'scope') this.scope = false;
      if (this.revokeAtParent === 'permission') this.permission = false;
    } else if (s.includes('FROM product_skus sku')) {
      const locking = s.includes('FOR SHARE');
      if (locking) {
        this.events.push('LINES');
        if (this.locationBusy) throw busy();
        if (this.raceLocation) this.locationActive = false;
      }
      if (this.locationActive) {
        rows = [{ requested_qty_base: this.changedConversion && locking ? '3.0000' : '2.0000' }];
        if (locking) this.linesHeld = true;
      }
      if (!locking && this.raceLocation) this.locationActive = false;
    } else if (s.includes("SELECT status='RETURNED'")) rows = [{ ok: this.returned }];
    else if (s.includes('SELECT now() AS now')) rows = [{ now: new Date('2026-11-05T12:00:00Z') }];
    else if (/^(INSERT|UPDATE|DELETE)\b/u.test(s.trim())) {
      this.writes.push(q);
      this.events.push(`FIRST_WRITE:${this.actorHeld}:${this.parentsHeld}:${this.linesHeld}`);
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
  // BR-01.04: draft write authority remains source-scoped. No destination grant is invented.
  vi.spyOn(access, 'scopes').mockImplementation(async () => [
    {
      source: 'USER' as const,
      source_id: actor.userId,
      scope_type: 'WAREHOUSE' as const,
      scope_id: source,
      effect: b.scope ? ('ALLOW' as const) : ('DENY' as const),
    },
  ]);
  const claims: Record<string, unknown>[] = [];
  const idem = {
    requestHash: (v: unknown) => JSON.stringify(v),
    claim: vi.fn(async (_trx: unknown, input: Record<string, unknown>) => {
      claims.push(input);
      return {
        id: id(15),
        replay: b.replay,
        responseJson: { id: transfer, source: 'ORIGINAL_SYNTHETIC_RECEIPT' },
      };
    }),
  } as unknown as IdempotencyService;
  const service = new StockTransferService(
    db as Database,
    access,
    {} as ApprovalRequestService,
    {} as InventoryPostingService,
    {} as AuditService,
    idem,
    {} as OutboxService,
  );
  const run = (mode: Mode) =>
    mode === 'create'
      ? service.create(actor, 'original-transfer-intent', {
          source_warehouse_id: source,
          destination_warehouse_id: destination,
          reason_code_id: reason,
          lines: [line],
        })
      : service.update(actor, 'original-transfer-intent', transfer, 1, {
          reason_code_id: reason,
          lines: [line],
        });
  return { b, claims, run };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
  vi.restoreAllMocks();
});
describe('BR-01.04/07.02 TRF-02/04 AC-TRF-01-02/04/05 draft references, fake SQL only', () => {
  it.each(modes)(
    'repro: %s cannot persist a draft against an inactive warehouse or branch',
    async (mode) => {
      const f = fixture();
      await expect(f.run(mode)).rejects.toMatchObject({ status: 404, code: 'RESOURCE_NOT_FOUND' });
      expect(f.b.writes).toHaveLength(0);
    },
  );
  it.each(modes)(
    'repro: %s cannot persist a draft line that lost its active location',
    async (mode) => {
      const f = fixture();
      f.b.raceParent = false;
      f.b.raceLocation = true;
      await expect(f.run(mode)).rejects.toMatchObject({ status: 404, code: 'RESOURCE_NOT_FOUND' });
      expect(f.b.writes).toHaveLength(0);
    },
  );
  it.each(modes)(
    '%s holds actor and ordered parents/lines before its first modeled write, without requiring destination authority',
    async (mode) => {
      const f = fixture();
      f.b.raceParent = false;
      await expect(f.run(mode)).rejects.toBe(firstWrite);
      expect(f.b.events).toContain('FIRST_WRITE:true:true:true');
      expect(f.b.events.indexOf('ACTOR')).toBeLessThan(f.b.events.indexOf('PARENTS'));
      expect(f.b.events.indexOf('PARENTS')).toBeLessThan(f.b.events.indexOf('LINES'));
      const actorQuery = f.b.queries.find((q) => q.sql.includes('FROM users'))!;
      expect(actorQuery.sql).toContain('FOR KEY SHARE NOWAIT');
      expect(actorQuery.parameters).toEqual([actor.companyId, actor.userId]);
      const parents = f.b.queries.find((q) => q.sql.includes('FROM warehouses warehouse'))!;
      expect(parents.sql).toContain('ORDER BY warehouse.id');
      expect(parents.sql).toContain('FOR SHARE OF warehouse,branch NOWAIT');
      expect(parents.parameters).toEqual([actor.companyId, destination, source]);
      const locked = f.b.queries.find((q) =>
        q.sql.includes('FOR SHARE OF source,destination,unit,sku NOWAIT'),
      )!;
      expect(locked.parameters).toContain(actor.companyId);
      expect(locked.parameters).toContain(sourceLocation);
      expect(locked.parameters).toContain(destinationLocation);
      expect(f.b.queries.some((q) => q.sql.includes('pg_advisory_xact_lock'))).toBe(false); // Drafts do not enter posting lock order.
      expect(f.b.writes).toHaveLength(1);
      expect(f.b.writes[0]!.sql).toContain(
        mode === 'create' ? 'INSERT INTO stock_transfers' : 'DELETE FROM stock_transfer_items',
      );
    },
  );
  for (const resource of ['actor', 'parent', 'location'] as const)
    it.each(modes)(`${resource} contention aborts %s without retry`, async (mode) => {
      const f = fixture();
      f.b.raceParent = false;
      if (resource === 'actor') f.b.actorBusy = true;
      if (resource === 'parent') f.b.parentBusy = true;
      if (resource === 'location') f.b.locationBusy = true;
      await expect(f.run(mode)).rejects.toMatchObject({
        status: 409,
        code: 'STATE_CONFLICT',
        retryable: false,
      });
      expect(f.b.writes).toHaveLength(0);
      expect(f.b.events.at(-1)).toBe('ROLLBACK');
    });
  it.each(modes)(
    '%s rejects changed parent binding rather than switching destination branch silently',
    async (mode) => {
      const f = fixture();
      f.b.raceParent = false;
      f.b.changedBranch = true;
      await expect(f.run(mode)).rejects.toMatchObject({ status: 409, code: 'STATE_CONFLICT' });
      expect(f.b.writes).toHaveLength(0);
    },
  );
  for (const mode of modes)
    it.each(['scope', 'permission'] as const)(
      `${mode} rechecks %s after acquiring parents`,
      async (authority) => {
        const f = fixture();
        f.b.raceParent = false;
        f.b.revokeAtParent = authority;
        await expect(f.run(mode)).rejects.toMatchObject({
          status: 403,
          code: authority === 'scope' ? 'SCOPE_FORBIDDEN' : 'FORBIDDEN',
        });
        expect(f.b.writes).toHaveLength(0);
      },
    );
  it('keeps the pre-claim canonical snapshot and original intent immutable when conversion changes before locking', async () => {
    const f = fixture();
    f.b.raceParent = false;
    f.b.changedConversion = true;
    await expect(f.run('create')).rejects.toMatchObject({ status: 409, code: 'STATE_CONFLICT' });
    expect(f.claims).toHaveLength(1);
    expect(f.claims[0]!.key).toBe('original-transfer-intent');
    expect(String(f.claims[0]!.requestHash)).toContain('"requested_qty_base":"2.0000"');
    expect(String(f.claims[0]!.requestHash)).not.toContain('3.0000');
    expect(f.b.writes).toHaveLength(0);
  });
  it('keeps update OCC ahead of mutation', async () => {
    const f = fixture();
    f.b.raceParent = false;
    f.b.version = 2;
    await expect(f.run('update')).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    expect(f.b.writes).toHaveLength(0);
  });
  it('preserves REQUESTED plus canonical RETURNED as editable without inventing a persisted status', async () => {
    const f = fixture();
    f.b.raceParent = false;
    f.b.status = 'REQUESTED';
    f.b.returned = true;
    await expect(f.run('update')).rejects.toBe(firstWrite);
    expect(f.b.events).toContain('FIRST_WRITE:true:true:true');
  });
  it('keeps non-returned REQUESTED transfers uneditable', async () => {
    const f = fixture();
    f.b.raceParent = false;
    f.b.status = 'REQUESTED';
    await expect(f.run('update')).rejects.toMatchObject({ status: 409, code: 'STATE_CONFLICT' });
    expect(f.b.writes).toHaveLength(0);
  });
  it.each(modes)(
    '%s returns the original idempotent receipt before new draft locking',
    async (mode) => {
      const f = fixture();
      f.b.replay = true;
      await expect(f.run(mode)).resolves.toEqual({
        id: transfer,
        source: 'ORIGINAL_SYNTHETIC_RECEIPT',
      });
      expect(f.b.events).not.toContain('ACTOR');
      expect(f.b.events).not.toContain('PARENTS');
      expect(f.b.events).not.toContain('LINES');
      expect(f.b.writes).toHaveLength(0);
    },
  );
});
