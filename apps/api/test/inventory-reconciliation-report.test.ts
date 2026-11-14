import { readFileSync } from 'node:fs';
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
} from '../src/modules/inventory-reconciliation/reconciliation.runtime.js';
import {
  InventoryReconciliationReports,
  reconciliationReportCommand,
  reconciliationReportDefinition,
} from '../src/modules/inventory-reconciliation/reconciliation-report.service.js';
import {
  PrivateReconciliationReportFiles,
  reportStorageKey,
  type ReportFileBinding,
  type ReportFileEvidence,
  type ReportCapabilityContext,
} from '../src/modules/inventory-reconciliation/reconciliation-report.files.js';
import {
  digest,
  privateCsv,
  reconcile,
  REPORT_CODE,
  RUN_TYPE,
  stable,
} from '../src/modules/inventory-reconciliation/reconciliation.schemas.js';
import { ReportDispatcherService } from '../src/modules/stock-demo-report/report-dispatcher.service.js';
import {
  ReportRegistry,
  type ReportDefinition,
} from '../src/modules/files-reporting/report-registry.js';
import type { MigrationDemoService } from '../src/modules/migration-demo/migration.service.js';
import type { StockReportService } from '../src/modules/stock-demo-report/stock-report.service.js';

const id = (n: number) => `9a000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor: ActorContext = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 4,
  requestId: id(4),
};
const branch = id(5),
  warehouse = id(6),
  runId = id(20),
  time = new Date('2026-11-01T18:00:00.000Z');
const snapshot = (snapshotRunId = runId) =>
  reconcile(
    {
      company_id: actor.companyId,
      branch_id: branch,
      warehouse_id: warehouse,
      captured_at: new Date(time.getTime() - 2000).toISOString(),
      rows: [
        {
          sku_id: id(8),
          stock_location_id: id(7),
          base_unit_id: id(9),
          ledger_entries: 1,
          ledger_on_hand: '2.0000',
          cache_on_hand: '1.0000',
        },
      ],
      control: { pair_count: 1, ledger_entries: 1, cache_rows: 1 },
    },
    {
      companyId: actor.companyId,
      runId: snapshotRunId,
      requestedBy: actor.userId,
      branchId: branch,
      scope: { warehouse_id: warehouse },
    },
  );
const command = {
  report_code: REPORT_CODE,
  format: 'CSV',
  parameters_json: { definition_version: 1, run_id: runId },
};
type Row = Record<string, unknown>;
interface State {
  jobs: Map<string, Row>;
  files: Map<string, Row>;
  idem: Map<string, Row>;
  audit: string[];
  outbox: string[];
}
// SQL is compiled by real Kysely/PostgresDialect; execution is an in-memory fake.
// Its mutex models serialized claims, NOT PostgreSQL locking/MVCC or native IO.
class FakeDriver implements Driver {
  state: State = { jobs: new Map(), files: new Map(), idem: new Map(), audit: [], outbox: [] };
  saved: State | undefined;
  calls: CompiledQuery[] = [];
  isolations: TransactionSettings[] = [];
  busy = false;
  waiters: Array<() => void> = [];
  active = true;
  branch = branch;
  contextWarehouse = warehouse;
  now = time;
  failCommit = false;
  uncertainCommit = false;
  changedRun = false;
  connection: DatabaseConnection = {
    executeQuery: async <R>(q: CompiledQuery): Promise<QueryResult<R>> => ({
      rows: structuredClone(this.execute(q)) as R[],
    }),
    async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
      throw new Error('No streaming');
    },
  };
  async init() {}
  async destroy() {}
  async acquireConnection() {
    if (this.busy) await new Promise<void>((resolve) => this.waiters.push(resolve));
    else this.busy = true;
    return this.connection;
  }
  async releaseConnection() {
    const next = this.waiters.shift();
    if (next) next();
    else this.busy = false;
  }
  async beginTransaction(_c: DatabaseConnection, settings: TransactionSettings) {
    this.saved = structuredClone(this.state);
    this.isolations.push(settings);
  }
  async commitTransaction() {
    if (this.failCommit) {
      this.failCommit = false;
      throw new Error('synthetic secret commit detail');
    }
    this.saved = undefined;
    if (this.uncertainCommit) {
      this.uncertainCommit = false;
      throw new Error('synthetic uncertain commit');
    }
  }
  async rollbackTransaction() {
    if (this.saved) this.state = this.saved;
    this.saved = undefined;
  }
  execute(q: CompiledQuery): unknown[] {
    this.calls.push(q);
    const s = q.sql.replace(/\s+/g, ' ').trim(),
      p = q.parameters;
    if (s.startsWith('SELECT s.selected_branch_id'))
      return this.active &&
        p[0] === actor.companyId &&
        p[1] === actor.userId &&
        p[2] === actor.sessionId &&
        p[3] === actor.securityEpoch
        ? [
            {
              selected_branch_id: this.branch,
              selected_warehouse_id: this.contextWarehouse,
              selected_counter_id: null,
            },
          ]
        : [];
    if (s.startsWith('SELECT w.branch_id'))
      return p[0] === actor.companyId && p[1] === warehouse ? [{ branch_id: this.branch }] : [];
    if (s.startsWith('SELECT EXISTS(SELECT 1 FROM stock_locations')) return [{ invalid: false }];
    if (s.startsWith('SELECT id,company_id,created_by')) {
      const r = snapshot(String(p[1])),
        generated = new Date(time.getTime() - 1000).toISOString(),
        bytes = privateCsv(r, generated);
      return p[0] === actor.companyId && [runId, id(88)].includes(String(p[1])) && p[2] === RUN_TYPE
        ? [
            {
              id: p[1],
              company_id: actor.companyId,
              created_by: actor.userId,
              run_type: RUN_TYPE,
              status: 'COMPLETED',
              started_at: time,
              completed_at: time,
              scope_json: {
                definition_version: 1,
                scope: r.scope,
                branch_id: branch,
                session_id: actor.sessionId,
                security_epoch: 4,
                request_id: actor.requestId,
              },
              result_json: {
                snapshot: this.changedRun ? { ...r, source_hash: '0'.repeat(64) } : r,
                generated_at: generated,
                csv: {
                  run_id: p[1],
                  company_id: actor.companyId,
                  warehouse_id: warehouse,
                  source_hash: r.source_hash,
                  sha256: digest(bytes),
                  byte_size: bytes.byteLength,
                  media_type: 'text/csv',
                },
              },
            },
          ]
        : [];
    }
    if (s.startsWith('SELECT clock_timestamp()')) return [{ now: this.now }];
    if (s.startsWith('SELECT pg_advisory')) return [];
    if (s.startsWith('SELECT id, request_hash'))
      return [...this.state.idem.values()].filter(
        (r) => r.company_id === p[0] && r.scope === p[1] && r.key_value === p[2],
      );
    if (s.startsWith('INSERT INTO idempotency_keys')) {
      this.state.idem.set(String(p[0]), {
        id: p[0],
        company_id: p[1],
        scope: p[2],
        key_value: p[3],
        request_hash: p[4],
        resource_type: null,
        resource_id: null,
        response_json: null,
        response_code: null,
        expires_at: new Date('2099-01-01'),
      });
      return [];
    }
    if (s.startsWith('UPDATE idempotency_keys')) {
      Object.assign(this.state.idem.get(String(p[5]))!, {
        response_code: p[0],
        response_json: JSON.parse(String(p[1])),
        resource_type: p[2],
        resource_id: p[3],
      });
      return [];
    }
    if (s.startsWith('INSERT INTO report_jobs')) {
      this.state.jobs.set(String(p[0]), {
        id: p[0],
        company_id: p[1],
        report_code: p[2],
        requested_by: p[3],
        parameters_json: JSON.parse(String(p[4])),
        as_of_at: new Date(String(p[5])),
        format: 'CSV',
        status: 'QUEUED',
        request_session_id: p[7],
        request_security_epoch: p[8],
        source_snapshot_json: JSON.parse(String(p[9])),
        version_no: 1,
        output_attachment_id: null,
        row_count: null,
        completed_at: null,
      });
      return [];
    }
    if (s.startsWith('SELECT * FROM report_jobs'))
      return [...this.state.jobs.values()].filter(
        (r) =>
          r.id === p[0] &&
          r.company_id === p[1] &&
          r.requested_by === p[2] &&
          r.report_code === p[3],
      );
    if (s.startsWith('SELECT id FROM report_jobs'))
      return [...this.state.jobs.values()].filter(
        (r) => r.id === p[0] && r.company_id === p[1] && r.report_code === p[2],
      );
    if (s.startsWith("UPDATE report_jobs SET status='RUNNING'")) {
      const j = this.state.jobs.get(String(p[1]))!;
      Object.assign(j, { status: 'RUNNING', version_no: Number(j.version_no) + 1 });
      return [];
    }
    if (s.startsWith("UPDATE report_jobs SET status='COMPLETED'")) {
      const j = this.state.jobs.get(String(p[3]))!;
      Object.assign(j, {
        status: 'COMPLETED',
        output_attachment_id: p[0],
        row_count: p[1],
        completed_at: this.now,
        version_no: Number(j.version_no) + 1,
      });
      return [];
    }
    if (s.startsWith("UPDATE report_jobs SET status='FAILED'")) {
      const j = this.state.jobs.get(String(p[1]))!;
      Object.assign(j, {
        status: 'FAILED',
        completed_at: this.now,
        version_no: Number(j.version_no) + 1,
      });
      return [];
    }
    if (s.startsWith('INSERT INTO attachments')) {
      this.state.files.set(String(p[0]), {
        id: p[0],
        company_id: p[1],
        storage_key: p[2],
        file_name: p[3],
        mime_type: 'text/csv',
        byte_size: p[4],
        sha256: p[5],
        classification: p[6],
        uploaded_by: p[7],
        owning_type: 'report_job',
        owning_id: p[9],
        accepted_evidence_json: JSON.parse(String(p[10])),
        deleted_at: null,
      });
      return [];
    }
    if (s.startsWith('SELECT * FROM attachments'))
      return [...this.state.files.values()].filter(
        (r) =>
          r.id === p[0] &&
          r.company_id === p[1] &&
          r.owning_id === p[2] &&
          r.classification === p[3] &&
          r.owning_type === 'report_job' &&
          r.deleted_at === null,
      );
    if (s.startsWith('SELECT a.owning_id'))
      return [...this.state.files.values()]
        .filter((r) => {
          const j = this.state.jobs.get(String(r.owning_id));
          return (
            r.id === p[0] &&
            r.company_id === p[1] &&
            r.owning_type === 'report_job' &&
            r.deleted_at === null &&
            j?.company_id === r.company_id &&
            j?.report_code === p[2] &&
            j?.output_attachment_id === r.id
          );
        })
        .map((r) => ({ owning_id: r.owning_id }));
    throw new Error('Unmodelled SQL: ' + s);
  }
}
class FakeDialect extends PostgresDialect {
  constructor(readonly fake: FakeDriver) {
    super({
      pool: async () => {
        throw new Error('Native database forbidden');
      },
    });
  }
  override createDriver() {
    return this.fake;
  }
}
class FakeFiles extends PrivateReconciliationReportFiles {
  objects = new Map<string, { binding: ReportFileBinding; bytes: Uint8Array }>();
  stages = 0;
  reads = 0;
  onRead: (() => void) | undefined;
  available = true;
  alter: ((e: ReportFileEvidence) => void) | undefined;
  caps = new Map<string, string>();
  override configured() {
    return this.available;
  }
  override async stage(binding: ReportFileBinding, bytes: Uint8Array) {
    this.stages++;
    const key = reportStorageKey(binding);
    if (this.objects.has(key)) throw new Error('write once');
    this.objects.set(key, { binding: structuredClone(binding), bytes: Buffer.from(bytes) });
  }
  override async readAndVerify(b: ReportFileBinding): Promise<ReportFileEvidence> {
    this.reads++;
    this.onRead?.();
    const item = this.objects.get(reportStorageKey(b));
    if (!item) throw new Error('synthetic missing object');
    const e: ReportFileEvidence = {
      binding: structuredClone(item.binding),
      bytes: Buffer.from(item.bytes),
      scan: {
        receipt_id: id(90),
        binding_hash: digest(stable(item.binding)),
        sha256: item.binding.sha256,
        byte_size: item.binding.byte_size,
        detected_mime: 'text/csv',
        provider: 'SYNTHETIC_SCANNER',
        engine_version: 'MOCK',
        clean: true,
        signature_verified: true,
        scanned_at: time.toISOString(),
        definition_at: new Date(time.getTime() - 1000).toISOString(),
      },
    };
    this.alter?.(e);
    return e;
  }
  override issue(context: ReportCapabilityContext, now: number) {
    const until = now + 300000,
      signature = digest(stable({ context, until }));
    this.caps.set(signature, stable({ context, until }));
    return { until, signature };
  }
  override verify(context: ReportCapabilityContext, until: number, signature: string) {
    if (this.caps.get(signature) !== stable({ context, until }))
      throw new AppError(403, 'FORBIDDEN', 'Synthetic capability mismatch');
  }
}
let driver: FakeDriver,
  db: Kysely<DatabaseSchema>,
  core: InventoryReconciliationService,
  service: InventoryReconciliationReports,
  files: FakeFiles,
  granted: string[],
  scopes: EffectiveScope[],
  audit: AuditService,
  outbox: OutboxService;
beforeEach(() => {
  driver = new FakeDriver();
  db = new Kysely<DatabaseSchema>({ dialect: new FakeDialect(driver) });
  files = new FakeFiles();
  granted = [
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
    return id(91);
  });
  outbox = new OutboxService();
  vi.spyOn(outbox, 'append').mockImplementation(async (_trx, input) => {
    driver.state.outbox.push(input.eventType);
    return id(92);
  });
  const runtime = new InventoryReconciliationRuntime();
  vi.spyOn(runtime, 'assertEnabled').mockImplementation(() => {});
  core = new InventoryReconciliationService(
    db,
    access,
    audit,
    outbox,
    new IdempotencyService(),
    runtime,
    new InventoryReconciliationReader(),
    new PrivateReconciliationFiles(),
  );
  service = new InventoryReconciliationReports(
    db,
    core,
    files,
    audit,
    outbox,
    new IdempotencyService(),
  );
});
afterEach(async () => {
  await db.destroy();
  vi.restoreAllMocks();
});
async function complete() {
  const receipt = await service.request(actor, 'report-intent', command);
  await service.process(actor, receipt.id);
  const job = driver.state.jobs.get(receipt.id)!;
  return { job, attachment: String(job.output_attachment_id) };
}

describe('AUD01 canonical report/private attachment binding (synthetic only)', () => {
  it('defaults deny before allocation and retains inactive AppModule composition', async () => {
    expect(new PrivateReconciliationReportFiles().configured()).toBe(false);
    files.available = false;
    await expect(service.request(actor, 'off', command)).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
    });
    expect(driver.calls).toHaveLength(0);
    const app = readFileSync(new URL('../src/app.module.ts', import.meta.url), 'utf8');
    expect(app).not.toContain('InventoryReconciliationModule');
  });
  it('rejects client file/capture/identity parameters and non-CSV requests', () => {
    for (const raw of [
      { ...command, company_id: actor.companyId },
      { ...command, format: 'PDF' },
      { ...command, parameters_json: { ...command.parameters_json, snapshot: snapshot() } },
      { ...command, parameters_json: { ...command.parameters_json, storage_key: '../escape' } },
    ])
      expect(reconciliationReportCommand.safeParse(raw).success).toBe(false);
  });
  it('stores canonical capture/job/session and replays original intent without new work', async () => {
    const a = await service.request(actor, 'same', command),
      b = await service.request(actor, 'same', structuredClone(command));
    expect(b).toEqual(a);
    expect(driver.state.jobs.size).toBe(1);
    expect(driver.state.audit).toEqual(['report.job.requested']);
    const row = driver.state.jobs.get(a.id)!;
    expect(row.request_session_id).toBe(actor.sessionId);
    expect(row.as_of_at).toEqual(new Date(snapshot().captured_at));
    const other = { ...command, parameters_json: { ...command.parameters_json, run_id: id(88) } };
    await expect(service.request(actor, 'same', other)).rejects.toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
    });
    expect(driver.state.jobs.size).toBe(1);
  });
  it.each([
    'report.generate',
    'report.read',
    'reconciliation.read',
    'inventory.ledger.read',
    'inventory.balance.read',
  ])('withholds request without current %s', async (permission) => {
    granted = granted.filter((p) => p !== permission);
    await expect(service.request(actor, 'denied', command)).rejects.toMatchObject({ status: 403 });
    expect(driver.state.jobs.size).toBe(0);
  });
  it('denies expired auth, cross-company, scoped DENY and changed warehouse parent before output', async () => {
    const { job, attachment } = await complete();
    driver.active = false;
    await expect(service.read(actor, String(job.id))).rejects.toMatchObject({ status: 401 });
    driver.active = true;
    await expect(
      service.downloadInstruction({ ...actor, companyId: id(99) }, attachment),
    ).rejects.toMatchObject({ status: 404 });
    scopes.push({
      source: 'USER',
      source_id: actor.userId,
      scope_type: 'WAREHOUSE',
      scope_id: warehouse,
      effect: 'DENY',
    });
    await expect(service.downloadInstruction(actor, attachment)).rejects.toMatchObject({
      status: 403,
    });
    scopes.pop();
    driver.branch = id(98);
    await expect(service.downloadInstruction(actor, attachment)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
  });
  it('requires original worker session/epoch, without a new claim or file', async () => {
    const j = await service.request(actor, 'worker', command);
    driver.state.jobs.get(j.id)!.request_session_id = id(44);
    await expect(service.process(actor, j.id)).rejects.toMatchObject({ status: 401 });
    expect(files.stages).toBe(0);
    expect(driver.state.jobs.get(j.id)!.status).toBe('QUEUED');
  });
  it('serializes duplicate synthetic claims; one immutable attachment and no second stage', async () => {
    const j = await service.request(actor, 'concurrent', command);
    const results = await Promise.all([service.process(actor, j.id), service.process(actor, j.id)]);
    expect(results.map((r) => r.status)).toEqual(['COMPLETED', 'COMPLETED']);
    expect(files.stages).toBe(1);
    expect(driver.state.files.size).toBe(1);
    expect(driver.calls.some((q) => q.sql.includes('FOR UPDATE'))).toBe(true);
    expect(driver.isolations.some((s) => s.isolationLevel === 'repeatable read')).toBe(true);
    expect(
      driver.calls.every(
        (q) => !/^(INSERT INTO|UPDATE|DELETE FROM) (stock_balances|inventory_ledger)/i.test(q.sql),
      ),
    ).toBe(true);
  });
  it.each(['audit', 'outbox', 'commit'])(
    'withholds attachment/completion on %s failure; preserves staged private orphan',
    async (failure) => {
      const j = await service.request(actor, 'rollback', command);
      if (failure === 'audit')
        vi.mocked(audit.append).mockRejectedValueOnce(new Error('synthetic secret audit detail'));
      if (failure === 'outbox')
        vi.mocked(outbox.append).mockRejectedValueOnce(new Error('synthetic secret outbox detail'));
      if (failure === 'commit') driver.failCommit = true;
      await expect(service.process(actor, j.id)).rejects.toMatchObject({
        code: 'REPORT_FAILED',
        message: 'Laporan belum dapat diselesaikan',
      });
      expect(driver.state.files.size).toBe(0);
      expect(driver.state.jobs.get(j.id)!.status).toBe('FAILED');
      expect(files.objects.size).toBe(1);
    },
  );
  it('does not overwrite an uncertain completion commit or duplicate the staged object', async () => {
    const j = await service.request(actor, 'uncertain', command);
    driver.uncertainCommit = true;
    await expect(service.process(actor, j.id)).rejects.toMatchObject({ code: 'REPORT_FAILED' });
    expect(driver.state.jobs.get(j.id)!.status).toBe('COMPLETED');
    await service.process(actor, j.id);
    expect(files.stages).toBe(1);
  });
  it.each(['binding', 'signature', 'receipt', 'bytes', 'mime', 'stale', 'future', 'rejected'])(
    'rejects fresh file %s evidence even when saved metadata says completed',
    async (kind) => {
      const { attachment } = await complete();
      files.alter = (e) => {
        if (kind === 'binding') e.binding.warehouse_id = id(40);
        if (kind === 'signature') e.scan.signature_verified = false;
        if (kind === 'rejected') e.scan.clean = false;
        if (kind === 'receipt') e.scan.binding_hash = '0'.repeat(64);
        if (kind === 'bytes') e.bytes = Buffer.from('tamper');
        if (kind === 'mime') e.scan.detected_mime = 'text/html';
        if (kind === 'stale') e.scan.definition_at = '2000-01-01T00:00:00Z';
        if (kind === 'future') e.scan.scanned_at = '2099-01-01T00:00:00Z';
      };
      await expect(service.downloadInstruction(actor, attachment)).rejects.toMatchObject({
        code: 'FILE_EVIDENCE_INVALID',
      });
      expect(files.caps.size).toBe(0);
    },
  );
  it('requires fresh source scope and attachment permission after actual fake file IO', async () => {
    const { attachment } = await complete();
    files.onRead = () => {
      granted = granted.filter((p) => p !== 'attachment.read');
    };
    await expect(service.downloadInstruction(actor, attachment)).rejects.toMatchObject({
      status: 403,
    });
    expect(files.caps.size).toBe(0);
    granted.push('attachment.read');
    files.onRead = () => {
      driver.active = false;
    };
    await expect(service.downloadInstruction(actor, attachment)).rejects.toMatchObject({
      status: 401,
    });
  });
  it('withholds even metadata and issued capability when output audit/commit fails', async () => {
    const { job, attachment } = await complete();
    vi.mocked(audit.append).mockRejectedValueOnce(new Error('synthetic audit detail'));
    await expect(service.read(actor, String(job.id))).rejects.toMatchObject({
      code: 'EXPORT_FAILED',
      message: 'Bukti output belum dapat dilepas',
    });
    files.onRead = () => {
      driver.failCommit = true;
    };
    await expect(service.downloadInstruction(actor, attachment)).rejects.toBeDefined();
    expect(driver.state.audit).not.toContain('report.output.checked');
  });
  it('binds short-lived capability to current actor/session/epoch and checks expiry twice', async () => {
    const { attachment } = await complete(),
      instruction = await service.downloadInstruction(actor, attachment),
      url = new URL(instruction.download_url, 'http://synthetic.invalid');
    const until = Number(url.searchParams.get('until')),
      signature = url.searchParams.get('signature')!;
    const readsBeforeInvalidCapability = files.reads;
    await expect(service.download(actor, attachment, until, '0'.repeat(64))).rejects.toMatchObject({
      status: 403,
    });
    expect(files.reads).toBe(readsBeforeInvalidCapability);
    const output = await service.download(actor, attachment, until, signature);
    expect(output.mime).toBe('text/csv');
    expect(output.bytes.toString()).toContain(REPORT_CODE);
    const binding = [...files.objects.values()][0]!.binding;
    expect(() =>
      files.verify(
        { binding, actor_id: actor.userId, session_id: id(98), security_epoch: 4 },
        until,
        signature,
      ),
    ).toThrow();
    expect(() =>
      files.verify(
        {
          binding: { ...binding, job_id: id(98) },
          actor_id: actor.userId,
          session_id: actor.sessionId,
          security_epoch: 4,
        },
        until,
        signature,
      ),
    ).toThrow();
    files.onRead = () => {
      driver.now = new Date(until + 1);
    };
    await expect(service.download(actor, attachment, until, signature)).rejects.toMatchObject({
      status: 403,
    });
  });
  it('rejects substituted parent/run/capture and mismatched canonical attachment links', async () => {
    const { job, attachment } = await complete();
    const f = driver.state.files.get(attachment)!;
    const saved = structuredClone(f.accepted_evidence_json);
    f.accepted_evidence_json = { ...(saved as Row), run_id: id(66) };
    await expect(service.downloadInstruction(actor, attachment)).rejects.toMatchObject({
      code: 'FILE_EVIDENCE_INVALID',
    });
    driver.state.files.get(attachment)!.accepted_evidence_json = saved;
    driver.changedRun = true;
    await expect(service.read(actor, String(job.id))).rejects.toBeDefined();
    driver.changedRun = false;
    driver.state.files.get(attachment)!.owning_id = id(67);
    await expect(service.downloadInstruction(actor, attachment)).rejects.toMatchObject({
      status: 404,
    });
  });
  it('replays historical CSV bytes without querying live inventory, guards each read and keeps job time separate', async () => {
    const { job, attachment } = await complete();
    const before = driver.calls.length;
    const meta = await service.read(actor, String(job.id));
    expect(meta.as_of_at).toBe(snapshot().captured_at);
    expect(meta.output_available).toBe(true);
    const instruction = await service.downloadInstruction(actor, attachment),
      u = new URL(instruction.download_url, 'http://synthetic.invalid');
    const a = await service.download(
      actor,
      attachment,
      Number(u.searchParams.get('until')),
      u.searchParams.get('signature')!,
    );
    const b = await service.download(
      actor,
      attachment,
      Number(u.searchParams.get('until')),
      u.searchParams.get('signature')!,
    );
    expect(a.bytes.equals(b.bytes)).toBe(true);
    expect(
      driver.calls
        .slice(before)
        .some(
          (q) => q.sql.includes('FROM inventory_ledger') || q.sql.includes('FROM stock_balances'),
        ),
    ).toBe(false);
  });
  it('uses canonical dispatcher only when explicitly injected, preserving default deny and legacy delegation', async () => {
    const migration = {
      report: vi.fn(),
      readReport: vi.fn(),
      download: vi.fn(),
      downloadInstruction: vi.fn(),
    } as unknown as MigrationDemoService;
    const stock = {
      ownsJob: vi.fn(async () => false),
      ownsAttachment: vi.fn(async () => false),
    } as unknown as StockReportService;
    const inactive = new ReportDispatcherService(migration, stock);
    await expect(inactive.request(actor, 'off', command)).rejects.toMatchObject({ status: 404 });
    expect(migration.report).not.toHaveBeenCalled();
    const dispatcher = new ReportDispatcherService(migration, stock, service),
      j = await dispatcher.request(actor, 'active-fake', command);
    await service.process(actor, j.id);
    const attachment = String(driver.state.jobs.get(j.id)!.output_attachment_id);
    await expect(dispatcher.read(actor, j.id)).resolves.toMatchObject({ status: 'COMPLETED' });
    await expect(dispatcher.instruction(actor, attachment)).resolves.toHaveProperty('download_url');
    expect(migration.readReport).not.toHaveBeenCalled();
    expect(migration.downloadInstruction).not.toHaveBeenCalled();
    await dispatcher.read(actor, id(99));
    expect(migration.readReport).toHaveBeenCalledWith(actor, id(99));
  });
  it.each(['audit', 'outbox', 'commit'])(
    'rolls back request/idempotency/job together on %s failure',
    async (failure) => {
      if (failure === 'audit')
        vi.mocked(audit.append).mockRejectedValueOnce(new Error('synthetic audit'));
      if (failure === 'outbox')
        vi.mocked(outbox.append).mockRejectedValueOnce(new Error('synthetic outbox'));
      if (failure === 'commit') driver.failCommit = true;
      await expect(service.request(actor, 'atomic-request', command)).rejects.toBeDefined();
      expect(driver.state.jobs.size).toBe(0);
      expect(driver.state.idem.size).toBe(0);
      expect(driver.state.audit).toEqual([]);
      expect(driver.state.outbox).toEqual([]);
      expect(files.stages).toBe(0);
    },
  );
  it('separates generation permission from current read/download permissions and rejects changed context', async () => {
    const { job, attachment } = await complete();
    granted = granted.filter((p) => p !== 'report.generate');
    await expect(service.read(actor, String(job.id))).resolves.toMatchObject({
      output_available: true,
    });
    await expect(service.downloadInstruction(actor, attachment)).resolves.toHaveProperty(
      'download_url',
    );
    driver.contextWarehouse = id(98);
    await expect(service.downloadInstruction(actor, attachment)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
  });
  it('keeps legacy request/read/file routing when AUD01 provider is absent or default unavailable', async () => {
    const migration = {
      report: vi.fn(async () => ({ id: id(80) })),
      readReport: vi.fn(),
      download: vi.fn(),
      downloadInstruction: vi.fn(),
    } as unknown as MigrationDemoService;
    const stock = {
      request: vi.fn(async () => ({ id: id(81) })),
      ownsJob: vi.fn(async () => true),
      ownsAttachment: vi.fn(async () => true),
      read: vi.fn(),
      downloadInstruction: vi.fn(),
      download: vi.fn(),
    } as unknown as StockReportService;
    files.available = false;
    const dispatcher = new ReportDispatcherService(migration, stock, service);
    const stockCommand = {
      report_code: 'INVENTORY_STOCK_QUANTITY_V1',
      format: 'CSV',
      parameters_json: { definition_version: 1 },
    };
    const demoCommand = {
      report_code: 'MIGRATION_DEMO_PRODUCT_SKU_V1',
      format: 'CSV',
      parameters_json: { definition_version: 1, batch_id: id(82), expected_version: 1 },
    };
    await expect(dispatcher.request(actor, 'legacy-stock', stockCommand)).resolves.toEqual({
      id: id(81),
    });
    await expect(dispatcher.request(actor, 'legacy-demo', demoCommand)).resolves.toEqual({
      id: id(80),
    });
    await dispatcher.read(actor, id(81));
    await dispatcher.instruction(actor, id(83));
    await dispatcher.download(actor, id(83), 1, 'legacy');
    expect(stock.read).toHaveBeenCalledWith(actor, id(81));
    expect(stock.downloadInstruction).toHaveBeenCalledWith(actor, id(83));
    expect(stock.download).toHaveBeenCalledWith(actor, id(83), 1, 'legacy');
    expect(driver.calls).toHaveLength(0);
  });
  it('rejects invalid capability signer output and enforces no public download alias', async () => {
    const { attachment } = await complete();
    vi.spyOn(files, 'issue').mockReturnValue({
      until: time.getTime() + 300001,
      signature: 'a'.repeat(64),
    });
    await expect(service.downloadInstruction(actor, attachment)).rejects.toMatchObject({
      code: 'FILE_EVIDENCE_INVALID',
    });
    const controller = readFileSync(
      new URL(
        '../src/modules/inventory-reconciliation/reconciliation.controller.ts',
        import.meta.url,
      ),
      'utf8',
    );
    expect(controller).not.toContain('download');
    const foundation = readFileSync(
      new URL('../src/modules/files-reporting/report-foundation.service.ts', import.meta.url),
      'utf8',
    );
    expect(foundation).toContain('Bukti parent/scanner');
  });
  it('binds one scoped registry definition through module factories with default unavailable adapters', async () => {
    const definition = reconciliationReportDefinition(core, new PrivateReconciliationReportFiles());
    const registry = new ReportRegistry([definition]);
    expect(registry.list().map((d) => d.code)).toEqual([REPORT_CODE]);
    expect(new ReportRegistry().list()).toEqual([]);
    expect(
      await db
        .transaction()
        .execute(async (trx) =>
          definition.configured(actor, { definition_version: 1, run_id: runId }, trx),
        ),
    ).toBe(false);
    expect(driver.calls).toHaveLength(0);
    const moduleSource = readFileSync(
      new URL('../src/modules/inventory-reconciliation/reconciliation.module.ts', import.meta.url),
      'utf8',
    );
    expect(moduleSource).toContain('useFactory: reconciliationReportDefinition');
    expect(moduleSource).toContain('new ReportRegistry([definition])');
  });
});
