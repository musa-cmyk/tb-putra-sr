import { win32 as path } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/common/contracts.js';
import { InventoryReconciliationRuntime } from '../src/modules/inventory-reconciliation/reconciliation.runtime.js';
import { InventoryReconciliationCapabilities } from '../src/modules/inventory-reconciliation/reconciliation-capability.js';
import { digest } from '../src/modules/inventory-reconciliation/reconciliation.schemas.js';
import type { ReportFileBinding } from '../src/modules/inventory-reconciliation/reconciliation-report.files.js';
import {
  aud01LocalTarget,
  AUD01_CLAM_IMAGE,
  AUD01_PG_SOURCE_IMAGE,
  Aud01OwnedSupervisor,
  Aud01ClamScanner,
  Aud01LocalReportFiles,
  Aud01CoreRunFiles,
  UnavailableAud01Filesystem,
  UnavailableAud01Containers,
  type OwnedContainer,
  type Aud01ContainerDriver,
  type Aud01PrivateFilesystemDriver,
  type PrivateFileLease,
  type PostgresSpec,
  type ScannerSpec,
} from '../src/modules/inventory-reconciliation/reconciliation-local-adapters.js';

const id = (n: number) => `6d000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const initial = Date.parse('2026-11-02T00:00:00Z'),
  target = aud01LocalTarget('20261102000000000_abcdef');
const bytes = Buffer.from('synthetic fixture CSV\r\n'),
  pgImage = 'postgres@sha256:' + 'a'.repeat(64);
const binding = (): ReportFileBinding => ({
  definition_version: 1,
  report_code: 'INVENTORY_RECONCILIATION_V1',
  run_id: id(4),
  job_id: id(5),
  attachment_id: id(6),
  company_id: id(1),
  branch_id: id(7),
  warehouse_id: id(8),
  requested_by: id(2),
  request_session_id: id(3),
  request_security_epoch: 2,
  source_hash: 'a'.repeat(64),
  sha256: digest(bytes),
  byte_size: bytes.byteLength,
  media_type: 'text/csv',
  generated_at: new Date(initial).toISOString(),
});
class FakeFs implements Aud01PrivateFilesystemDriver {
  available = true;
  records = new Map<string, Buffer>();
  rootOpens = 0;
  rootCloses = 0;
  fileCloses = 0;
  writes = 0;
  syncs = 0;
  redirect = false;
  wrongPath = false;
  mutateOnWrite = false;
  closeFails = false;
  configured() {
    return this.available;
  }
  async openCheckedRoot(root: string) {
    this.rootOpens++;
    return {
      assertBound: async (expected: string) => {
        if (expected !== target.privateRoot || root !== expected || this.redirect)
          throw new AppError(409, 'PATH_CHANGED', 'Synthetic reparse change');
      },
      open: async (relative: string, mode: 'NEW' | 'READ'): Promise<PrivateFileLease> => {
        if (
          (mode === 'NEW' && this.records.has(relative)) ||
          (mode === 'READ' && !this.records.has(relative))
        )
          throw new AppError(409, 'STATE_CONFLICT', 'Synthetic write-once/missing');
        return {
          nativePath: this.wrongPath ? 'D:\\outside.csv' : path.join(root, ...relative.split('/')),
          assertStable: async () => {
            if (this.redirect)
              throw new AppError(409, 'PATH_CHANGED', 'Synthetic handle invalidation');
          },
          readBounded: async (maximum) =>
            Buffer.from(this.records.get(relative) ?? []).subarray(0, maximum),
          writeNew: async (content) => {
            this.writes++;
            if (this.records.has(relative)) throw new Error('Synthetic duplicate write');
            this.records.set(relative, Buffer.from(content));
            if (this.mutateOnWrite) this.redirect = true;
          },
          sync: async () => {
            this.syncs++;
          },
          close: async () => {
            this.fileCloses++;
            if (this.closeFails) throw new Error('Synthetic close error');
          },
        };
      },
      close: async () => {
        this.rootCloses++;
      },
    };
  }
}
class FakeContainers implements Aud01ContainerDriver {
  records = new Map<string, OwnedContainer>();
  next = 1;
  badScan = '';
  controlClean = true;
  portClosed: boolean | null = true;
  force = false;
  drift = false;
  failPostInspect = false;
  afterScan: (() => void) | undefined;
  inspectCounts = new Map<string, number>();
  make(name: string, image: string, running: boolean, dataVolume: string | null): OwnedContainer {
    return {
      id: String(this.next++).padStart(64, '0'),
      name,
      image,
      run: target.run,
      purpose: target.purpose,
      running,
      exitCode: running ? null : 0,
      forced: false,
      dataVolume,
    };
  }
  startPostgres = vi.fn(async (spec: PostgresSpec) => {
    const r = this.make(spec.name, spec.image, true, spec.dataVolume);
    this.records.set(r.id, r);
    return structuredClone(r);
  });
  scan = vi.fn(async (spec: ScannerSpec) => {
    const r = this.make(spec.name, spec.image, false, null);
    this.records.set(r.id, r);
    let stdout =
      'ClamAV 1.5.4/123/\nBuild time: ' +
      new Date(initial - 1000).toUTCString() +
      '\nVerification OK.\n/source.bin: OK\nScanned files: 1\nInfected files: 0\n';
    if (this.badScan === 'version') stdout = stdout.replace('1.5.4', '9.9.9');
    if (this.badScan === 'signature')
      stdout = stdout.replace('Verification OK.', 'No verification');
    if (this.badScan === 'stale')
      stdout = stdout.replace(new Date(initial - 1000).toUTCString(), '01 Jan 2000 00:00 +0000');
    if (this.badScan === 'count') stdout = stdout.replace('Scanned files: 1', 'Scanned files: 0');
    if (this.badScan === 'warning') stdout += 'WARNING synthetic';
    if (this.badScan === 'large') stdout = 'x'.repeat(262145);
    if (this.badScan === 'exit') r.exitCode = 2;
    if (this.badScan === 'owner') r.run = 'other';
    this.afterScan?.();
    return {
      container: structuredClone(r),
      stdout,
      stderr: '',
      receiptId: id(80),
      detectedMime: this.badScan === 'mime' ? 'text/html' : 'text/csv',
    };
  });
  inspect = vi.fn(async (resourceId: string) => {
    const count = (this.inspectCounts.get(resourceId) ?? 0) + 1;
    this.inspectCounts.set(resourceId, count);
    if (this.failPostInspect && count > 1) throw new Error('Synthetic inspect error');
    const r = this.records.get(resourceId);
    if (!r) return null;
    return { ...structuredClone(r), ...(this.drift ? { run: 'other' } : {}) };
  });
  stop = vi.fn(async (resourceId: string, _grace: number, _timeout: number) => {
    const r = this.records.get(resourceId)!;
    r.running = false;
    r.exitCode = this.force ? 137 : 0;
    r.forced = this.force;
    return { forced: this.force };
  });
  postgresShutdownEvidence = vi.fn(async (_resourceId: string, _timeout: number) => ({
    controlClean: this.controlClean,
    portClosed: this.portClosed,
  }));
}
let fs: FakeFs,
  driver: FakeContainers,
  runtime: InventoryReconciliationRuntime,
  supervisor: Aud01OwnedSupervisor,
  files: Aud01LocalReportFiles,
  now: number,
  nonce: number,
  caps: InventoryReconciliationCapabilities;
beforeEach(() => {
  now = initial;
  nonce = 30;
  fs = new FakeFs();
  driver = new FakeContainers();
  runtime = new InventoryReconciliationRuntime();
  vi.spyOn(runtime, 'assertEnabled').mockImplementation(() => {});
  supervisor = new Aud01OwnedSupervisor(
    target,
    runtime,
    driver,
    { workDeadlineMs: initial + 10000, cleanupDeadlineMs: initial + 70000 },
    () => now,
  );
  caps = new InventoryReconciliationCapabilities(Uint8Array.from({ length: 32 }, (_, i) => i));
  files = new Aud01LocalReportFiles(
    supervisor,
    fs,
    new Aud01ClamScanner(supervisor, 'approved-readonly-definitions'),
    caps,
    () => id(nonce++),
  );
});
const startPg = () => supervisor.startPostgres(pgImage, { memoryBytes: 1073741824, cpus: 1 });

describe('AUD01 intended local adapters (fake IO/container driver only)', () => {
  const coreBinding = () => {
    const b = binding();
    return {
      run_id: b.run_id,
      company_id: b.company_id,
      warehouse_id: b.warehouse_id,
      source_hash: b.source_hash,
      sha256: b.sha256,
      byte_size: b.byte_size,
      media_type: b.media_type,
    };
  };
  const coreFiles = () =>
    new Aud01CoreRunFiles(
      supervisor,
      fs,
      new Aud01ClamScanner(supervisor, 'approved-readonly-definitions'),
      () => id(nonce++),
    );
  it('core run stages then freshly scans its own binding without fabricated report IDs', async () => {
    const b = coreBinding(),
      core = coreFiles();
    await core.stageAndVerify(b, bytes);
    const result = await core.readAndVerify(b);
    expect(result.binding).toEqual(b);
    expect(result.bytes).toEqual(bytes);
    expect('job_id' in result.binding).toBe(false);
    expect(driver.scan).toHaveBeenCalledTimes(2);
    expect([...fs.records.keys()][0]).toContain('/inventory-reconciliation-runs/');
    expect(result.scan.clean).toBe(true);
  });
  it('core run default runtime denies before any filesystem or scanner call', async () => {
    vi.mocked(runtime.assertEnabled).mockRestore();
    expect(coreFiles().configured()).toBe(false);
    await expect(coreFiles().stageAndVerify(coreBinding(), bytes)).rejects.toBeDefined();
    expect(fs.rootOpens).toBe(0);
    expect(driver.scan).not.toHaveBeenCalled();
  });
  it('core run rejects cross-scope, changed capture and extra report-binding keys', async () => {
    const b = coreBinding(),
      core = coreFiles();
    await core.stageAndVerify(b, bytes);
    for (const changed of [
      { ...b, company_id: id(90) },
      { ...b, run_id: id(90) },
      { ...b, source_hash: 'b'.repeat(64) },
      { ...b, warehouse_id: id(90) },
      { ...b, job_id: id(90) },
    ]) {
      await expect(core.readAndVerify(changed)).rejects.toBeDefined();
    }
  });
  it('core run failed scan retains written immutable bytes and releases all leases', async () => {
    driver.badScan = 'signature';
    await expect(coreFiles().stageAndVerify(coreBinding(), bytes)).rejects.toBeDefined();
    expect(fs.records.size).toBe(1);
    expect(fs.fileCloses).toBe(2);
    expect(fs.rootCloses).toBe(2);
  });
  it('core run duplicate cannot overwrite or silently retry scan as a new intent', async () => {
    const core = coreFiles(),
      b = coreBinding();
    await core.stageAndVerify(b, bytes);
    await expect(core.stageAndVerify(b, bytes)).rejects.toBeDefined();
    expect(fs.writes).toBe(1);
    expect(driver.scan).toHaveBeenCalledTimes(1);
  });
  it('core run rejects mismatched bytes before opening storage', async () => {
    await expect(
      coreFiles().stageAndVerify(coreBinding(), Buffer.from('bad')),
    ).rejects.toBeDefined();
    expect(fs.rootOpens).toBe(0);
  });
  it('report file key binds warehouse and capture as well as the canonical job IDs', async () => {
    await files.stage(binding(), bytes);
    for (const b of [
      { ...binding(), warehouse_id: id(80) },
      { ...binding(), source_hash: 'b'.repeat(64) },
    ]) {
      await expect(files.readAndVerify(b)).rejects.toBeDefined();
    }
  });
  it('pins target and deadlines independently of caller-owned object mutation', () => {
    const suppliedTarget = { ...target };
    const suppliedBudget = { workDeadlineMs: initial + 10000, cleanupDeadlineMs: initial + 70000 };
    const pinned = new Aud01OwnedSupervisor(
      suppliedTarget,
      runtime,
      driver,
      suppliedBudget,
      () => now,
    );
    suppliedTarget.privateRoot = 'D:\\outside';
    suppliedBudget.workDeadlineMs = initial + 900000;
    expect(pinned.target.privateRoot).toBe(target.privateRoot);
    now = initial + 10001;
    expect(() => pinned.workBudget()).toThrow();
  });
  it('rejects a report scanner bound to another owned supervisor', () => {
    const other = new Aud01OwnedSupervisor(
      target,
      runtime,
      driver,
      { workDeadlineMs: initial + 10000, cleanupDeadlineMs: initial + 70000 },
      () => now,
    );
    expect(
      () =>
        new Aud01LocalReportFiles(
          supervisor,
          fs,
          new Aud01ClamScanner(other, 'approved-readonly-definitions'),
          caps,
          () => id(99),
        ),
    ).toThrow();
  });
  it('derives a fresh AUD01 namespace from the existing disposable Docker model', () => {
    expect(AUD01_PG_SOURCE_IMAGE).toBe('postgres:17.9-bookworm');
    expect(target.database).not.toBe('tbpsr');
    expect(target.postgresName).toContain('aud01');
    expect(target.privateRoot).toContain('D:\\Webite');
    expect(() => aud01LocalTarget('../escape')).toThrow();
  });
  it('remains disabled with unavailable/native-default runtime and drivers', async () => {
    vi.mocked(runtime.assertEnabled).mockRestore();
    expect(files.configured()).toBe(false);
    await expect(files.stage(binding(), bytes)).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
    });
    await expect(startPg()).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    expect(driver.startPostgres).not.toHaveBeenCalled();
    expect(fs.rootOpens).toBe(0);
    expect(new UnavailableAud01Filesystem().configured()).toBe(false);
    await expect(new UnavailableAud01Containers().inspect()).rejects.toBeDefined();
  });
  it('stages exact bytes once, flushes and closes leases; duplicate never overwrites', async () => {
    await files.stage(binding(), bytes);
    expect(fs.writes).toBe(1);
    expect(fs.syncs).toBe(1);
    expect(fs.rootCloses).toBe(1);
    expect(fs.fileCloses).toBe(1);
    await expect(files.stage(binding(), bytes)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect(fs.writes).toBe(1);
    expect(fs.rootCloses).toBe(2);
  });
  it('rejects malformed binding or wrong bytes before opening a root', async () => {
    await expect(
      files.stage({ ...binding(), company_id: '../escape' }, bytes),
    ).rejects.toBeDefined();
    await expect(files.stage(binding(), Buffer.from('wrong'))).rejects.toBeDefined();
    expect(fs.rootOpens).toBe(0);
  });
  it('rejects redirected path and still closes root/file leases', async () => {
    fs.wrongPath = true;
    await expect(files.stage(binding(), bytes)).rejects.toMatchObject({
      code: 'LOCAL_EVIDENCE_INVALID',
    });
    expect(fs.writes).toBe(0);
    expect(fs.rootCloses).toBe(1);
    expect(fs.fileCloses).toBe(1);
  });
  it('withholds success on root/reparse change or close failure, retaining private partial bytes', async () => {
    fs.mutateOnWrite = true;
    await expect(files.stage(binding(), bytes)).rejects.toMatchObject({ code: 'PATH_CHANGED' });
    expect(fs.records.size).toBe(1);
    expect(fs.rootCloses).toBe(1);
    expect(fs.fileCloses).toBe(1);
  });
  it('withholds success when a file close fails and closes the root anyway', async () => {
    fs.closeFails = true;
    await expect(files.stage(binding(), bytes)).rejects.toThrow('Synthetic close error');
    expect(fs.rootCloses).toBe(1);
    expect(fs.records.size).toBe(1);
  });
  it('requires a fresh owned scan and exact full binding/bytes on every read', async () => {
    await files.stage(binding(), bytes);
    const a = await files.readAndVerify(binding()),
      b = await files.readAndVerify(binding());
    expect(a.bytes).toEqual(bytes);
    expect(b.binding).toEqual(binding());
    expect(a.scan.signature_verified).toBe(true);
    expect(driver.scan).toHaveBeenCalledTimes(2);
    expect(driver.scan.mock.calls[0]![0]).toMatchObject({
      image: AUD01_CLAM_IMAGE,
      network: 'none',
      readOnly: true,
      capDrop: 'ALL',
      pull: 'never',
      adoptExisting: false,
      memoryBytes: 4294967296,
      maxOutputBytes: 262144,
    });
    expect(fs.fileCloses).toBe(3);
    expect(fs.rootCloses).toBe(3);
  });
  it.each(['version', 'signature', 'stale', 'count', 'warning', 'large', 'exit', 'owner', 'mime'])(
    'rejects invalid scanner %s without releasing file bytes',
    async (kind) => {
      await files.stage(binding(), bytes);
      driver.badScan = kind;
      await expect(files.readAndVerify(binding())).rejects.toMatchObject({
        code: 'LOCAL_EVIDENCE_INVALID',
      });
      expect(fs.rootCloses).toBe(2);
      expect(fs.fileCloses).toBe(2);
    },
  );
  it('rejects changed bytes during scanning and preserves owned cleanup receipt', async () => {
    await files.stage(binding(), bytes);
    driver.afterScan = () => {
      for (const k of fs.records.keys()) fs.records.set(k, Buffer.from('changed'));
    };
    await expect(files.readAndVerify(binding())).rejects.toMatchObject({
      code: 'LOCAL_EVIDENCE_INVALID',
    });
    expect((await supervisor.cleanup())[0]).toMatchObject({
      processAbsent: true,
      outcome: 'NORMAL',
    });
  });
  it('tracks a completed owned scan even if its work deadline expires before return', async () => {
    await files.stage(binding(), bytes);
    driver.afterScan = () => {
      now = initial + 10001;
    };
    await expect(files.readAndVerify(binding())).rejects.toMatchObject({ code: 'DEADLINE' });
    expect((await supervisor.cleanup())[0]).toMatchObject({
      processAbsent: true,
      outcome: 'NORMAL',
    });
  });
  it('starts only a pinned PG plan with loopback/dedicated volume and no secret in public spec', async () => {
    await expect(
      supervisor.startPostgres(AUD01_PG_SOURCE_IMAGE, { memoryBytes: 1073741824, cpus: 1 }),
    ).rejects.toBeDefined();
    expect(driver.startPostgres).not.toHaveBeenCalled();
    await startPg();
    expect(driver.startPostgres.mock.calls[0]![0]).toMatchObject({
      sourceImage: AUD01_PG_SOURCE_IMAGE,
      image: pgImage,
      publish: '127.0.0.1::5432',
      dataVolume: target.dataVolume,
      database: target.database,
      pull: 'never',
      adoptExisting: false,
    });
    expect(JSON.stringify(driver.startPostgres.mock.calls)).not.toMatch(
      /password|credential|secret/i,
    );
  });
  it('allows owned cleanup after work authority expires and verifies PG clean control plus closed port', async () => {
    const pg = await startPg();
    now = initial + 10001;
    vi.mocked(runtime.assertEnabled).mockImplementation(() => {
      throw new Error('work gate expired');
    });
    const r = await supervisor.cleanup();
    expect(r).toEqual([
      {
        id: pg.id,
        name: pg.name,
        stopRequested: true,
        forceInvoked: false,
        processAbsent: true,
        portClosed: true,
        outcome: 'NORMAL',
      },
    ]);
    await supervisor.cleanup();
    expect(driver.stop).toHaveBeenCalledTimes(1);
  });
  it.each(['control', 'port'])('cannot claim normal PG cleanup without %s proof', async (kind) => {
    await startPg();
    if (kind === 'control') driver.controlClean = false;
    else driver.portClosed = null;
    expect((await supervisor.cleanup())[0]!.outcome).toBe('UNVERIFIED');
  });
  it('retains actual forced termination fact even if post-stop inspection fails', async () => {
    await startPg();
    driver.force = true;
    driver.failPostInspect = true;
    expect((await supervisor.cleanup())[0]).toMatchObject({
      forceInvoked: true,
      processAbsent: null,
      outcome: 'FORCED',
    });
    expect(driver.stop).toHaveBeenCalledTimes(1);
  });
  it('never stops a resource whose actual identity changed', async () => {
    await startPg();
    driver.drift = true;
    expect((await supervisor.cleanup())[0]!.outcome).toBe('UNVERIFIED');
    expect(driver.stop).not.toHaveBeenCalled();
  });
  it('retains UNKNOWN after uncertain launch instead of stopping an unidentified container', async () => {
    driver.startPostgres.mockRejectedValueOnce(new Error('synthetic uncertain launch'));
    await expect(startPg()).rejects.toThrow();
    expect((await supervisor.cleanup())[0]).toMatchObject({
      id: null,
      name: target.postgresName,
      outcome: 'UNVERIFIED',
    });
    expect(driver.stop).not.toHaveBeenCalled();
  });
  it('does not attempt stop after cleanup deadline or restart a consumed identity', async () => {
    await startPg();
    await expect(startPg()).rejects.toBeDefined();
    expect(driver.startPostgres).toHaveBeenCalledTimes(1);
    now = initial + 70001;
    expect((await supervisor.cleanup())[0]).toMatchObject({ outcome: 'UNVERIFIED' });
    expect(driver.stop).not.toHaveBeenCalled();
  });
  it('reports absent container without inventing historical normal shutdown', async () => {
    const pg = await startPg();
    driver.records.delete(pg.id);
    expect((await supervisor.cleanup())[0]).toMatchObject({
      processAbsent: true,
      outcome: 'UNVERIFIED',
    });
    expect(driver.stop).not.toHaveBeenCalled();
  });
  it('does not authorize any container adoption without a begun attempt', () => {
    const receipt = driver.make(target.postgresName, pgImage, true, target.dataVolume);
    expect(() =>
      supervisor.register(receipt, { name: target.postgresName, image: pgImage }),
    ).toThrow();
  });
  it('reflects signer availability without changing the default private port activation', () => {
    const empty = new InventoryReconciliationCapabilities();
    expect(empty.configured()).toBe(false);
    expect(caps.configured()).toBe(true);
    caps.destroy();
    expect(caps.configured()).toBe(false);
    expect(files.configured()).toBe(false);
  });
});
