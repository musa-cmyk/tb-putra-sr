import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  Kysely,
  PostgresDialect,
  type Driver,
  type DatabaseConnection,
  type CompiledQuery,
  type QueryResult,
  type TransactionSettings,
} from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, type ActorContext } from '../src/common/contracts.js';
import {
  AccessPolicyService,
  type EffectiveScope,
} from '../src/modules/identity-access/access-policy.service.js';
import { AuditService } from '../src/modules/audit/audit.service.js';
import { OutboxService } from '../src/modules/outbox/outbox.service.js';
import { IdempotencyService } from '../src/modules/idempotency/idempotency.service.js';
import { InventoryReconciliationReader } from '../src/modules/inventory-reconciliation/reconciliation.reader.js';
import { InventoryReconciliationService } from '../src/modules/inventory-reconciliation/reconciliation.service.js';
import {
  InventoryReconciliationRuntime,
  PrivateReconciliationFiles,
  type PrivateCsvBinding,
  type VerifiedPrivateCsv,
} from '../src/modules/inventory-reconciliation/reconciliation.runtime.js';
import {
  checkedResult,
  digest,
  MAX_PAIRS,
  privateCsv,
  reconcile,
  RUN_TYPE,
  runCommand,
  stable,
  type Capture,
} from '../src/modules/inventory-reconciliation/reconciliation.schemas.js';

const id = (n: number) => `8a000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor: ActorContext = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 4,
  requestId: id(4),
};
const branch = id(5),
  warehouse = id(6),
  location = id(7),
  sku = id(8),
  unit = id(9),
  now = new Date('2026-11-01T16:00:00.000Z');
const input = { run_type: RUN_TYPE, scope: { warehouse_id: warehouse } };
function capture(): Capture {
  return {
    company_id: actor.companyId,
    branch_id: branch,
    warehouse_id: warehouse,
    captured_at: now.toISOString(),
    rows: [
      {
        sku_id: sku,
        stock_location_id: location,
        base_unit_id: unit,
        ledger_entries: 3,
        ledger_on_hand: '2.0000',
        cache_on_hand: '1.0000',
      },
    ],
    control: { pair_count: 1, ledger_entries: 3, cache_rows: 1 },
  };
}
const binding = (runId = id(20)) => ({
  companyId: actor.companyId,
  runId,
  requestedBy: actor.userId,
  branchId: branch,
  scope: input.scope,
});
interface FakeRun {
  id: string;
  company_id: string;
  created_by: string;
  run_type: string;
  scope_json: Record<string, unknown>;
  status: string;
  result_json: unknown;
  started_at: Date;
  completed_at: Date | null;
}
interface FakeIdem {
  id: string;
  company_id: string;
  scope: string;
  key_value: string;
  request_hash: string;
  resource_type: string | null;
  resource_id: string | null;
  response_code: number | null;
  response_json: unknown;
  expires_at: Date;
}
interface State {
  runs: Map<string, FakeRun>;
  idem: Map<string, FakeIdem>;
  audit: string[];
  outbox: string[];
}
class FakeDriver implements Driver {
  state: State = { runs: new Map(), idem: new Map(), audit: [], outbox: [] };
  saved: State | undefined;
  calls: Array<{ sql: string; parameters: readonly unknown[] }> = [];
  isolations: TransactionSettings[] = [];
  source = capture();
  sessionActive = true;
  invalidLocation = false;
  targetPresent = true;
  branchId = branch;
  context = {
    selected_branch_id: branch,
    selected_warehouse_id: warehouse,
    selected_counter_id: null as string | null,
  };
  failCommit = false;
  uncertainCommit = false;
  committed = false;
  connection: DatabaseConnection = {
    executeQuery: async <R>(query: CompiledQuery): Promise<QueryResult<R>> => ({
      rows: structuredClone(this.execute(query)) as R[],
    }),
    async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
      throw new Error('Streaming not enabled in fake');
    },
  };
  async init() {}
  async acquireConnection() {
    return this.connection;
  }
  async releaseConnection() {}
  async destroy() {}
  async beginTransaction(_connection: DatabaseConnection, settings: TransactionSettings) {
    if (this.saved) throw new Error('Concurrent fake transactions unsupported');
    this.saved = structuredClone(this.state);
    this.committed = false;
    this.isolations.push(settings);
  }
  async commitTransaction() {
    if (this.failCommit) {
      this.failCommit = false;
      throw new Error('synthetic commit failure');
    }
    if (this.uncertainCommit) {
      this.uncertainCommit = false;
      this.committed = true;
      this.saved = undefined;
      throw new Error('synthetic uncertain commit');
    }
    this.saved = undefined;
  }
  async rollbackTransaction() {
    if (this.saved && !this.committed) this.state = this.saved;
    this.saved = undefined;
  }
  execute(query: CompiledQuery): unknown[] {
    const s = query.sql.replace(/\s+/g, ' ').trim(),
      p = query.parameters;
    this.calls.push({ sql: s, parameters: p });
    if (s.startsWith('SELECT s.selected_branch_id'))
      return this.sessionActive ? [this.context] : [];
    if (s.startsWith('SELECT w.branch_id'))
      return this.targetPresent && p[0] === actor.companyId && p[1] === warehouse
        ? [{ branch_id: this.branchId }]
        : [];
    if (s.startsWith('SELECT EXISTS(SELECT 1 FROM stock_locations'))
      return [{ invalid: this.invalidLocation }];
    if (
      s.startsWith('SELECT id FROM stock_locations') ||
      s.startsWith('SELECT id FROM product_skus')
    )
      return this.targetPresent ? [{ id: p[1] }] : [];
    if (s.startsWith('SELECT pg_advisory')) return [];
    if (s.startsWith('SELECT id, request_hash'))
      return [...this.state.idem.values()].filter(
        (r) => r.company_id === p[0] && r.scope === p[1] && r.key_value === p[2],
      );
    if (s.startsWith('INSERT INTO idempotency_keys')) {
      this.state.idem.set(String(p[0]), {
        id: String(p[0]),
        company_id: String(p[1]),
        scope: String(p[2]),
        key_value: String(p[3]),
        request_hash: String(p[4]),
        resource_type: null,
        resource_id: null,
        response_code: null,
        response_json: null,
        expires_at: new Date('2099-01-01T00:00:00Z'),
      });
      return [];
    }
    if (s.startsWith('UPDATE idempotency_keys')) {
      const row = this.state.idem.get(String(p[5]));
      if (!row) throw new Error('Missing fake key');
      Object.assign(row, {
        response_code: p[0],
        response_json: JSON.parse(String(p[1])),
        resource_type: p[2],
        resource_id: p[3],
      });
      return [];
    }
    if (s.startsWith('SELECT id FROM reconciliation_runs'))
      return [...this.state.runs.values()]
        .filter(
          (r) =>
            r.company_id === p[0] &&
            r.run_type === p[1] &&
            ['QUEUED', 'RUNNING'].includes(r.status) &&
            (r.scope_json.scope as { warehouse_id: string }).warehouse_id === p[2],
        )
        .map((r) => ({ id: r.id }));
    if (s.startsWith('INSERT INTO reconciliation_runs')) {
      this.state.runs.set(String(p[0]), {
        id: String(p[0]),
        company_id: String(p[1]),
        run_type: String(p[2]),
        scope_json: JSON.parse(String(p[3])),
        created_by: String(p[4]),
        status: 'QUEUED',
        result_json: null,
        started_at: now,
        completed_at: null,
      });
      return [];
    }
    if (s.startsWith('SELECT id,company_id,created_by'))
      return [...this.state.runs.values()].filter(
        (r) => r.company_id === p[0] && r.id === p[1] && r.run_type === p[2],
      );
    if (s.startsWith('SELECT id,company_id,scope_json'))
      return [...this.state.runs.values()].filter((r) => r.id === p[0] && r.run_type === p[1]);
    if (s.startsWith("UPDATE reconciliation_runs SET status='RUNNING'")) {
      const row = this.state.runs.get(String(p[0]));
      if (row && row.company_id === p[1] && row.status === 'QUEUED') row.status = 'RUNNING';
      return [];
    }
    if (s.startsWith("UPDATE reconciliation_runs SET status='COMPLETED'")) {
      const row = this.state.runs.get(String(p[2]));
      if (row && row.company_id === p[3] && row.status === 'RUNNING')
        Object.assign(row, {
          status: 'COMPLETED',
          result_json: JSON.parse(String(p[1])),
          completed_at: now,
        });
      return [];
    }
    if (s.startsWith("UPDATE reconciliation_runs SET status='FAILED'")) {
      const row = this.state.runs.get(String(p[1]));
      if (row && row.company_id === p[2] && row.status === 'QUEUED')
        Object.assign(row, {
          status: 'FAILED',
          result_json: JSON.parse(String(p[0])),
          completed_at: now,
        });
      return [];
    }
    if (s.startsWith('WITH locations AS'))
      return s.includes('SELECT keys.sku_id') ? this.source.rows : [this.source.control];
    if (s === 'SELECT transaction_timestamp() captured_at') return [{ captured_at: now }];
    if (s === 'SELECT clock_timestamp() now') return [{ now }];
    throw new Error('Unrecognized fake SQL: ' + s);
  }
}
class FakeDialect extends PostgresDialect {
  constructor(readonly driver: FakeDriver) {
    super({
      pool: async () => {
        throw new Error('Native pool is forbidden in this suite');
      },
    });
  }
  override createDriver() {
    return this.driver;
  }
}
class FakeFiles extends PrivateReconciliationFiles {
  artifacts = new Map<string, { binding: PrivateCsvBinding; bytes: Uint8Array }>();
  available = true;
  clean = true;
  signature = true;
  stale = false;
  tamper = false;
  onRead: (() => void) | undefined;
  override configured() {
    return this.available;
  }
  override async stageAndVerify(b: PrivateCsvBinding, bytes: Uint8Array) {
    this.artifacts.set(b.run_id, { binding: structuredClone(b), bytes: Buffer.from(bytes) });
  }
  override async readAndVerify(b: PrivateCsvBinding): Promise<VerifiedPrivateCsv> {
    this.onRead?.();
    const item = this.artifacts.get(b.run_id);
    if (!item) throw new AppError(409, 'DEPENDENCY_UNAVAILABLE', 'Synthetic file missing');
    return {
      binding: structuredClone(item.binding),
      bytes: this.tamper ? Buffer.from('tampered') : Buffer.from(item.bytes),
      scan: {
        clean: this.clean,
        signature_verified: this.signature,
        scanned_at: now.toISOString(),
        definition_at: new Date(now.getTime() - (this.stale ? 86400001 : 1000)).toISOString(),
      },
    };
  }
}
let driver: FakeDriver,
  db: Kysely<DatabaseSchema>,
  files: FakeFiles,
  service: InventoryReconciliationService;
let granted: string[], scopes: EffectiveScope[], audit: AuditService, outbox: OutboxService;
beforeEach(() => {
  driver = new FakeDriver();
  db = new Kysely<DatabaseSchema>({ dialect: new FakeDialect(driver) });
  files = new FakeFiles();
  granted = [
    'reconciliation.run',
    'reconciliation.read',
    'inventory.ledger.read',
    'inventory.balance.read',
    'report.generate',
    'report.read',
    'attachment.read',
  ];
  scopes = [
    {
      source: 'USER',
      source_id: actor.userId,
      scope_type: 'COMPANY',
      scope_id: actor.companyId,
      effect: 'ALLOW',
    },
  ];
  const access = new AccessPolicyService(db);
  vi.spyOn(access, 'permissions').mockImplementation(async () => [...granted]);
  vi.spyOn(access, 'scopes').mockImplementation(async () => structuredClone(scopes));
  audit = new AuditService();
  vi.spyOn(audit, 'append').mockImplementation(async (_trx, input) => {
    driver.state.audit.push(input.action);
    return id(90);
  });
  outbox = new OutboxService();
  vi.spyOn(outbox, 'append').mockImplementation(async (_trx, input) => {
    driver.state.outbox.push(input.eventType);
    return id(91);
  });
  const runtime = new InventoryReconciliationRuntime();
  vi.spyOn(runtime, 'assertEnabled').mockImplementation(() => {});
  service = new InventoryReconciliationService(
    db,
    access,
    audit,
    outbox,
    new IdempotencyService(),
    runtime,
    new InventoryReconciliationReader(),
    files,
  );
});
afterEach(async () => {
  await db.destroy();
  vi.restoreAllMocks();
});
async function requested() {
  return service.request(actor, 'synthetic-command-key', input);
}
async function completed() {
  const r = await requested();
  await service.process(actor, r.id);
  return r.id;
}

describe('CTL-12/13 / AC-AUD-01-03..05 pure inventory result', () => {
  it('uses exact signed decimals for each SKU/location without cross-unit netting', () => {
    const c = capture();
    c.rows[0]!.ledger_on_hand = '999999999999999.1234';
    c.rows[0]!.cache_on_hand = '999999999999999.0234';
    const r = reconcile(c, binding());
    expect(r.rows[0]!.delta).toBe('-0.1000');
    expect(r.mismatch_count).toBe(1);
  });
  it('preserves a missing cache as null instead of treating it as zero', () => {
    const c = capture();
    c.rows[0]!.cache_on_hand = null;
    c.control.cache_rows = 0;
    const r = reconcile(c, binding());
    expect(r.rows[0]).toMatchObject({
      cache_on_hand: null,
      delta: null,
      outcome: 'MISSING_CACHE',
      expected_on_hand: '2.0000',
    });
  });
  it('distinguishes known empty source from unknown/incomplete source', () => {
    const c = capture();
    c.rows = [];
    c.control = { pair_count: 0, ledger_entries: 0, cache_rows: 0 };
    expect(reconcile(c, binding())).toMatchObject({ row_count: 0, mismatch_count: 0 });
    c.control.ledger_entries = 1;
    expect(() => reconcile(c, binding())).toThrow(AppError);
  });
  it('uses mathematical zero only for a completely enumerated cache-only group', () => {
    const c = capture();
    c.rows[0]!.ledger_entries = 0;
    c.rows[0]!.ledger_on_hand = null;
    c.control.ledger_entries = 0;
    expect(reconcile(c, binding()).rows[0]).toMatchObject({
      expected_on_hand: '0.0000',
      delta: '1.0000',
      outcome: 'MISMATCH',
    });
  });
  it.each(['pair_count', 'ledger_entries', 'cache_rows'] as const)(
    'withholds output when independent %s control disagrees',
    (field) => {
      const c = capture();
      c.control[field]++;
      expect(() => reconcile(c, binding())).toThrow(AppError);
    },
  );
  it('rejects duplicate keys, mismatched scope/unit and an oversized source rather than truncating', () => {
    const c = capture();
    c.rows.push({ ...c.rows[0]! });
    expect(() => reconcile(c, binding())).toThrow();
    expect(() =>
      reconcile(capture(), { ...binding(), scope: { warehouse_id: id(999) } }),
    ).toThrow();
    const many = capture();
    many.rows = Array.from({ length: MAX_PAIRS + 1 }, (_, i) => ({
      ...many.rows[0]!,
      stock_location_id: id(100 + i),
    }));
    expect(() => reconcile(many, binding())).toThrow();
    const units = capture();
    units.rows.push({ ...units.rows[0]!, stock_location_id: id(11), base_unit_id: id(12) });
    expect(() => reconcile(units, binding())).toThrow();
  });
  it('checks the complete immutable source/result hash and emits only allowlisted private CSV fields', () => {
    const r = reconcile(capture(), binding()),
      copy = structuredClone(r);
    copy.rows[0]!.delta = '0.0000';
    expect(() => checkedResult(copy)).toThrow();
    const text = privateCsv(r, now.toISOString()).toString('utf8');
    expect(text).toContain('"-1.0000"');
    expect(text).toContain('"METADATA"');
    expect(text).not.toMatch(/reserved|available|unit_cost|password|token|session_id/);
    expect(text.endsWith('\r\n')).toBe(true);
    expect(() => checkedResult({ ...r, password: 'synthetic' })).toThrow();
  });
  it('does not accept client authority/control/as-of/path parameters', () => {
    for (const key of ['company_id', 'expected_count', 'COMPLETE', 'capture_at', 'file_path'])
      expect(() => runCommand.parse({ ...input, [key]: 'synthetic' })).toThrow();
  });
});

describe('AC-AUD-01 source slice with compiled SQL and fake transaction/file adapters', () => {
  it('is disabled before any query, file access or timer by default', async () => {
    vi.mocked(service.runtime.assertEnabled).mockRestore();
    await expect(requested()).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    expect(driver.calls).toHaveLength(0);
    expect(files.artifacts.size).toBe(0);
  });
  it('does not allocate a run when private adapters are unavailable', async () => {
    files.available = false;
    await expect(requested()).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    expect(driver.calls).toHaveLength(0);
  });
  it('fits canonical idempotency scope varchar64 while retaining actor identity', async () => {
    const first = await requested();
    const row = [...driver.state.idem.values()][0]!;
    expect(row.scope.length).toBeLessThanOrEqual(64);
    expect(row.scope.endsWith(actor.userId)).toBe(true);
    await service.process(actor, first.id);
    const second = await service.request(actor, 'schema-second-intent', input);
    files.clean = false;
    await expect(service.process(actor, second.id)).rejects.toMatchObject({
      code: 'FILE_EVIDENCE_INVALID',
    });
    const updates = driver.calls.filter((q) => q.sql.startsWith('UPDATE reconciliation_runs'));
    expect(updates.some((q) => q.sql.includes("status='FAILED'"))).toBe(true);
    for (const q of updates) {
      expect(q.sql).toContain('version_no=version_no+1');
      expect(q.sql).toContain('updated_at=clock_timestamp()');
      // Core worker already requires the original creator/session. No new SQL
      // parameter position or authority is introduced by ROOT bookkeeping.
      expect(q.sql).toContain('updated_by=created_by');
    }
  });
  it('binds exact replay/payload conflict and rejects a second active run without duplicate metadata', async () => {
    const one = await requested(),
      two = await requested();
    expect(two).toEqual(one);
    expect(driver.state.runs.size).toBe(1);
    expect(driver.state.audit).toEqual(['inventory.reconciliation.requested']);
    await expect(
      service.request(actor, 'synthetic-command-key', {
        ...input,
        scope: { ...input.scope, sku_id: sku },
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await expect(service.request(actor, 'another-key', input)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
    expect(driver.state.runs.size).toBe(1);
  });
  it('captures/counts/CSV/completion evidence on the same repeatable-read transaction and never writes stock', async () => {
    const id = await completed(),
      result = await service.read(actor, id);
    expect(result).toMatchObject({ status: 'COMPLETED', row_count: 1, mismatch_count: 1 });
    expect(driver.isolations.slice(0, 3).every((s) => s.isolationLevel === 'repeatable read')).toBe(
      true,
    );
    expect(driver.calls.filter((c) => c.sql.startsWith('WITH locations')).length).toBe(2);
    expect(
      driver.calls.find(
        (c) => c.sql.startsWith('WITH locations') && c.sql.includes('SELECT (SELECT count'),
      )!.sql,
    ).not.toContain('LIMIT');
    expect(
      driver.calls.some((c) =>
        /^(UPDATE|INSERT INTO|DELETE FROM) (stock_balances|inventory_ledger|inventory_postings)/.test(
          c.sql,
        ),
      ),
    ).toBe(false);
    expect(driver.state.audit).toContain('inventory.reconciliation.completed');
    expect(driver.state.outbox).toContain('inventory.reconciliation.completed');
    const before = structuredClone(driver.state);
    await service.process(actor, id);
    expect(driver.state).toEqual(before);
  });
  it.each(['reconciliation.run', 'inventory.ledger.read', 'inventory.balance.read'])(
    'withholds allocation without %s',
    async (permission) => {
      granted = granted.filter((p) => p !== permission);
      await expect(requested()).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(driver.state.runs.size).toBe(0);
    },
  );
  it('enforces fresh session, company and DENY scope without exposing another target', async () => {
    driver.sessionActive = false;
    await expect(requested()).rejects.toMatchObject({ status: 401 });
    driver.sessionActive = true;
    scopes.push({
      source: 'USER',
      source_id: actor.userId,
      scope_type: 'WAREHOUSE',
      scope_id: warehouse,
      effect: 'DENY',
    });
    await expect(requested()).rejects.toMatchObject({ status: 403 });
    scopes.pop();
    await expect(
      service.request({ ...actor, companyId: id(999) }, 'other-company', input),
    ).rejects.toMatchObject({ status: 403 });
    expect(driver.state.runs.size).toBe(0);
  });
  it('fails closed for an invalid warehouse/location relationship', async () => {
    driver.invalidLocation = true;
    await expect(requested()).rejects.toMatchObject({ code: 'SOURCE_INCOMPLETE' });
    expect(driver.state.runs.size).toBe(0);
  });
  it.each(['capture', 'audit', 'outbox', 'commit'] as const)(
    'withholds results and preserves private evidence after %s failure',
    async (fault) => {
      const r = await requested();
      if (fault === 'capture') driver.source.control.pair_count++;
      if (fault === 'audit')
        vi.mocked(audit.append).mockImplementationOnce(async () => {
          throw new Error('synthetic audit failure');
        });
      if (fault === 'outbox')
        vi.mocked(outbox.append).mockImplementationOnce(async () => {
          throw new Error('synthetic outbox failure');
        });
      if (fault === 'commit') driver.failCommit = true;
      await expect(service.process(actor, r.id)).rejects.toBeInstanceOf(AppError);
      expect(driver.state.runs.get(r.id)?.status).toBe('FAILED');
      expect(await service.read(actor, r.id)).toMatchObject({
        status: 'FAILED',
        mismatch_count: null,
        rows: [],
      });
      await expect(service.csv(actor, r.id)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      expect(driver.state.audit).not.toContain('inventory.reconciliation.completed');
    },
  );
  it('does not overwrite a completed result when the commit response is uncertain', async () => {
    const r = await requested();
    driver.uncertainCommit = true;
    await expect(service.process(actor, r.id)).rejects.toMatchObject({
      code: 'RECONCILIATION_FAILED',
    });
    expect(driver.state.runs.get(r.id)?.status).toBe('COMPLETED');
    expect(await service.read(actor, r.id)).toMatchObject({ status: 'COMPLETED' });
  });
  it.each(['clean', 'signature', 'stale', 'tamper'] as const)(
    'rejects %s scanner/byte failure and exposes no partial output',
    async (fault) => {
      const r = await requested();
      if (fault === 'clean') files.clean = false;
      if (fault === 'signature') files.signature = false;
      if (fault === 'stale') files.stale = true;
      if (fault === 'tamper') files.tamper = true;
      await expect(service.process(actor, r.id)).rejects.toMatchObject({
        code: 'FILE_EVIDENCE_INVALID',
      });
      expect(driver.state.runs.get(r.id)?.status).toBe('FAILED');
    },
  );
  it('returns original immutable CSV only after fresh file verification and audited current authorization', async () => {
    const id = await completed(),
      before = structuredClone(driver.state.runs.get(id));
    const bytes = await service.csv(actor, id);
    expect(digest(bytes)).toBe(files.artifacts.get(id)?.binding.sha256);
    expect(driver.state.audit).toContain('inventory.reconciliation.exported');
    driver.source.rows[0]!.cache_on_hand = '9.0000';
    expect(await service.csv(actor, id)).toEqual(bytes);
    expect(driver.state.runs.get(id)).toEqual(before);
    files.tamper = true;
    await expect(service.csv(actor, id)).rejects.toMatchObject({ code: 'FILE_EVIDENCE_INVALID' });
  });
  it('does not release bytes when permission is revoked during private IO or export audit fails', async () => {
    const id = await completed();
    files.onRead = () => {
      granted = granted.filter((p) => p !== 'attachment.read');
    };
    await expect(service.csv(actor, id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(driver.state.audit).not.toContain('inventory.reconciliation.exported');
    files.onRead = undefined;
    granted.push('attachment.read');
    vi.mocked(audit.append).mockImplementationOnce(async () => {
      throw new Error('synthetic audit failure');
    });
    await expect(service.csv(actor, id)).rejects.toMatchObject({ code: 'EXPORT_FAILED' });
  });
  it('binds immutable pagination to run/capture/context and rejects altered/stale cursors', async () => {
    const second = { ...driver.source.rows[0]!, sku_id: id(18) };
    driver.source.rows.push(second);
    driver.source.control = { pair_count: 2, ledger_entries: 6, cache_rows: 2 };
    const runId = await completed();
    const first = await service.read(actor, runId, { page_size: 1 });
    expect(first.next_cursor).toBeTruthy();
    const next = await service.read(actor, runId, { page_size: 1, cursor: first.next_cursor });
    expect(next.rows[0]!.sku_id).toBe(second.sku_id);
    driver.context.selected_counter_id = runId;
    await expect(service.read(actor, runId, { cursor: first.next_cursor })).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
    await expect(service.read(actor, runId, { cursor: 'not-a-cursor' })).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
  });
  it.each(['before IO', 'during IO'])(
    'withholds old-branch output after warehouse reparenting %s',
    async (phase) => {
      const runId = await completed();
      if (phase === 'before IO') driver.branchId = id(55);
      else
        files.onRead = () => {
          driver.branchId = id(55);
        };
      await expect(service.csv(actor, runId)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      expect(driver.state.audit).not.toContain('inventory.reconciliation.exported');
      files.onRead = undefined;
      await expect(requested()).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      await expect(
        db
          .transaction()
          .execute(async (trx) =>
            service.definition().configured(actor, { definition_version: 1, run_id: runId }, trx),
          ),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    },
  );
  it('withholds both metadata and source rows after scope/permission changes or tampering', async () => {
    const id = await completed();
    granted = granted.filter((p) => p !== 'inventory.balance.read');
    await expect(service.read(actor, id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    granted.push('inventory.balance.read');
    const r = driver.state.runs.get(id)!;
    const output = r.result_json as { snapshot: { mismatch_count: number } };
    output.snapshot.mismatch_count = 0;
    await expect(service.read(actor, id)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await expect(
      service.read({ ...actor, companyId: id.replace(/.$/, 'f') }, id),
    ).rejects.toMatchObject({ status: 404 });
  });
  it('keeps report integration explicit and unregistered; missing adapters fail closed', async () => {
    const definition = service.definition();
    expect(definition.code).toBe('INVENTORY_RECONCILIATION_V1');
    expect(() =>
      definition.parse({ definition_version: 1, run_id: id(20), company_id: actor.companyId }),
    ).toThrow();
    files.available = false;
    expect(
      await db
        .transaction()
        .execute(async (trx) =>
          definition.configured(actor, { definition_version: 1, run_id: id(20) }, trx),
        ),
    ).toBe(false);
    const app = readFileSync(
      fileURLToPath(new URL('../src/app.module.ts', import.meta.url)),
      'utf8',
    );
    expect(app).not.toContain('InventoryReconciliationModule');
    const draft = readFileSync(
      fileURLToPath(
        new URL(
          '../src/modules/inventory-reconciliation/reconciliation.draft.sql',
          import.meta.url,
        ),
      ),
      'utf8',
    );
    expect(draft).toContain('BEFORE INSERT OR UPDATE OR DELETE');
    expect(draft).not.toMatch(/GRANT|ALTER TABLE stock_balances/);
  });
});
