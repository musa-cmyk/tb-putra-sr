import { win32 as path } from 'node:path';
import { z } from 'zod';
import { AppError } from '../../common/contracts.js';
import type { InventoryReconciliationRuntime } from './reconciliation.runtime.js';
import {
  PrivateReconciliationFiles,
  type PrivateCsvBinding,
  type VerifiedPrivateCsv,
} from './reconciliation.runtime.js';
import type { InventoryReconciliationCapabilities } from './reconciliation-capability.js';
import {
  PrivateReconciliationReportFiles,
  reportFileBinding,
  verifyReportFile,
  type ReportFileBinding,
  type ReportFileEvidence,
  type ReportCapabilityContext,
} from './reconciliation-report.files.js';
import { digest, stable } from './reconciliation.schemas.js';

export const AUD01_PG_SOURCE_IMAGE = 'postgres:17.9-bookworm';
export const AUD01_CLAM_IMAGE =
  'clamav/clamav@sha256:705e0723f02fc13bf6e5e8a8e13a8c44420acf5e7ed06dfa2197081da00c7a73';
export function aud01LocalTarget(run: string) {
  if (!/^\d{17}_[a-f0-9]{6}$/.test(run))
    throw new AppError(409, 'TARGET_INVALID', 'Identitas lab belum sah');
  return {
    run,
    purpose: 'aud01-inventory',
    database: 'tbpsr_aud01_' + run,
    postgresName: 'tbpsr-aud01-pg-' + run,
    dataVolume: 'tbpsr-aud01-' + run + '-data',
    privateRoot: path.join(
      'D:\\Webite\\Web TB. Putra Sumber Rejeki\\pricing-foundation\\.local\\aud01',
      run,
      'private',
    ),
  } as const;
}
export type Aud01LocalTarget = ReturnType<typeof aud01LocalTarget>;
const unavailable = (): never => {
  throw new AppError(409, 'DEPENDENCY_UNAVAILABLE', 'Driver lab belum tersedia');
};
// Same as an async stub that throws: the caller always receives a rejected promise.
const rejectUnavailable = <T>(): Promise<T> => Promise.resolve().then(unavailable);
const invalid = (): never => {
  throw new AppError(409, 'LOCAL_EVIDENCE_INVALID', 'Bukti lab tidak cocok');
};

// These are trusted server-side driver contracts, never HTTP/body receipts.
// The native implementation must hold checked root/ancestor/file handles against
// redirection/reparse/write races, implement bounded IO, and close on every path.
// No native provider is registered or fabricated by this source adapter.
export interface PrivateFileLease {
  readonly nativePath: string;
  assertStable(): Promise<void>;
  readBounded(maxBytes: number): Promise<Uint8Array>;
  writeNew(bytes: Uint8Array): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}
export interface PrivateRootLease {
  assertBound(root: string): Promise<void>;
  open(relative: string, mode: 'NEW' | 'READ'): Promise<PrivateFileLease>;
  close(): Promise<void>;
}
export interface Aud01PrivateFilesystemDriver {
  configured(): boolean;
  openCheckedRoot(root: string): Promise<PrivateRootLease>;
}
export class UnavailableAud01Filesystem implements Aud01PrivateFilesystemDriver {
  configured() {
    return false;
  }
  openCheckedRoot(): Promise<PrivateRootLease> {
    return rejectUnavailable();
  }
}
export interface OwnedContainer {
  id: string;
  name: string;
  image: string;
  run: string;
  purpose: string;
  running: boolean;
  exitCode: number | null;
  forced: boolean | null;
  dataVolume: string | null;
}
export interface PostgresSpec {
  name: string;
  database: string;
  sourceImage: typeof AUD01_PG_SOURCE_IMAGE;
  image: string;
  dataVolume: string;
  run: string;
  purpose: 'aud01-inventory';
  publish: '127.0.0.1::5432';
  pull: 'never';
  adoptExisting: false;
  timeoutMs: number;
  memoryBytes: number;
  cpus: number;
  // The driver owns its separately authorized secret injection, never an argv,
  // receipt, source constant or caller-provided password in this public spec.
}
export interface ScannerSpec {
  name: string;
  image: typeof AUD01_CLAM_IMAGE;
  run: string;
  purpose: 'aud01-inventory';
  file: string;
  definitionVolume: string;
  network: 'none';
  readOnly: true;
  capDrop: 'ALL';
  pull: 'never';
  adoptExisting: false;
  memoryBytes: 4294967296;
  cpus: 1;
  timeoutMs: number;
  maxOutputBytes: 262144;
}
export interface ScannerReceipt {
  container: OwnedContainer;
  stdout: string;
  stderr: string;
  receiptId: string;
  detectedMime: string;
}
export interface Aud01ContainerDriver {
  // Implementations keep credentials private; filtered metadata only, no env or
  // arbitrary raw inspect output. No pull/install/prune/global process lookup.
  startPostgres(spec: PostgresSpec): Promise<OwnedContainer>;
  scan(spec: ScannerSpec): Promise<ScannerReceipt>;
  inspect(id: string, timeoutMs: number): Promise<OwnedContainer | null>;
  stop(id: string, graceSeconds: number, timeoutMs: number): Promise<{ forced: boolean | null }>;
  postgresShutdownEvidence(
    id: string,
    timeoutMs: number,
  ): Promise<{ controlClean: boolean; portClosed: boolean | null }>;
}
export class UnavailableAud01Containers implements Aud01ContainerDriver {
  startPostgres(): Promise<OwnedContainer> {
    return rejectUnavailable();
  }
  scan(): Promise<ScannerReceipt> {
    return rejectUnavailable();
  }
  inspect(): Promise<OwnedContainer | null> {
    return rejectUnavailable();
  }
  stop(): Promise<{ forced: boolean | null }> {
    return rejectUnavailable();
  }
  postgresShutdownEvidence(): Promise<{ controlClean: boolean; portClosed: boolean | null }> {
    return rejectUnavailable();
  }
}
export interface LocalAdapterBudget {
  workDeadlineMs: number;
  cleanupDeadlineMs: number;
}
export interface CleanupReceipt {
  id: string | null;
  name: string;
  stopRequested: boolean;
  forceInvoked: boolean | null;
  processAbsent: boolean | null;
  portClosed: boolean | null;
  outcome: 'NORMAL' | 'FORCED' | 'UNVERIFIED';
}

// Owned-container lifecycle only. This neither starts a PG cluster nor adopts an
// existing database. Only receipts obtained while this runtime gate is valid can
// be registered; real launcher/container driver binding remains separate.
export class Aud01OwnedSupervisor {
  private owned = new Map<string, OwnedContainer>();
  private pending = new Map<string, { name: string; image: string }>();
  private cleaned = new Map<string, CleanupReceipt>();
  constructor(
    readonly target: Aud01LocalTarget,
    readonly runtime: InventoryReconciliationRuntime,
    readonly driver: Aud01ContainerDriver,
    readonly budget: LocalAdapterBudget,
    readonly clock: () => number,
  ) {
    if (
      stable(target) !== stable(aud01LocalTarget(target.run)) ||
      !Number.isSafeInteger(budget.workDeadlineMs) ||
      !Number.isSafeInteger(budget.cleanupDeadlineMs) ||
      budget.cleanupDeadlineMs <= budget.workDeadlineMs ||
      budget.cleanupDeadlineMs - budget.workDeadlineMs > 120000
    )
      invalid();
    this.target = Object.freeze(structuredClone(target));
    this.budget = Object.freeze(structuredClone(budget));
  }
  workBudget(maxMs = 30000) {
    this.runtime.assertEnabled();
    const remaining = this.budget.workDeadlineMs - this.clock();
    if (!Number.isSafeInteger(remaining) || remaining <= 0)
      throw new AppError(409, 'DEADLINE', 'Batas kerja lab tercapai');
    return Math.min(maxMs, remaining);
  }
  private same(a: OwnedContainer, b: OwnedContainer) {
    return (
      a.id === b.id &&
      a.name === b.name &&
      a.image === b.image &&
      a.run === b.run &&
      a.purpose === b.purpose &&
      a.dataVolume === b.dataVolume
    );
  }
  begin(expected: { name: string; image: string }, maxMs = 30000) {
    const prefix = 'tbpsr-aud01-scan-' + this.target.run + '-';
    const scanner =
      expected.name.startsWith(prefix) &&
      z.string().uuid().safeParse(expected.name.slice(prefix.length)).success &&
      expected.image === AUD01_CLAM_IMAGE;
    const pg =
      expected.name === this.target.postgresName &&
      /^postgres@sha256:[a-f0-9]{64}$/.test(expected.image);
    if (
      (!scanner && !pg) ||
      this.pending.has(expected.name) ||
      [...this.owned.values()].some((r) => r.name === expected.name)
    )
      invalid();
    const timeoutMs = this.workBudget(maxMs);
    this.pending.set(expected.name, structuredClone(expected));
    return timeoutMs;
  }
  register(receipt: OwnedContainer, expected: { name: string; image: string }) {
    if (stable(this.pending.get(expected.name)) !== stable(expected)) invalid();
    if (
      !/^[a-f0-9]{64}$/.test(receipt.id) ||
      receipt.run !== this.target.run ||
      receipt.purpose !== this.target.purpose ||
      receipt.name !== expected.name ||
      receipt.image !== expected.image ||
      (receipt.name === this.target.postgresName
        ? receipt.dataVolume !== this.target.dataVolume
        : receipt.dataVolume !== null)
    )
      invalid();
    const saved = this.owned.get(receipt.id);
    if (saved && !this.same(saved, receipt)) invalid();
    this.owned.set(receipt.id, structuredClone(receipt));
    this.pending.delete(expected.name);
  }
  async startPostgres(pinnedImage: string, caps: { memoryBytes: number; cpus: number }) {
    if (
      !Number.isSafeInteger(caps.memoryBytes) ||
      caps.memoryBytes <= 0 ||
      !Number.isFinite(caps.cpus) ||
      caps.cpus <= 0
    )
      invalid();
    const expected = { name: this.target.postgresName, image: pinnedImage },
      timeoutMs = this.begin(expected);
    const receipt = await this.driver.startPostgres({
      ...expected,
      sourceImage: AUD01_PG_SOURCE_IMAGE,
      database: this.target.database,
      dataVolume: this.target.dataVolume,
      run: this.target.run,
      purpose: 'aud01-inventory',
      publish: '127.0.0.1::5432',
      pull: 'never',
      adoptExisting: false,
      timeoutMs,
      ...caps,
    });
    this.register(receipt, expected);
    this.workBudget();
    return structuredClone(receipt);
  }
  async cleanup(): Promise<CleanupReceipt[]> {
    // Cleanup authority is the already registered owned receipt, not the expired
    // work gate. Default runtime cannot register any receipt. Never stop unknown.
    for (const [id, owned] of this.owned) {
      if (this.cleaned.has(id)) continue;
      const receipt: CleanupReceipt = {
        id,
        name: owned.name,
        stopRequested: false,
        forceInvoked: owned.forced,
        processAbsent: null,
        portClosed: null,
        outcome: 'UNVERIFIED',
      };
      const remaining = () => {
        const value = this.budget.cleanupDeadlineMs - this.clock();
        if (!Number.isSafeInteger(value) || value <= 0) throw new Error('cleanup deadline');
        return Math.min(30000, value);
      };
      try {
        if (remaining() <= 0) throw new Error('cleanup deadline');
        let current = await this.driver.inspect(id, remaining());
        if (!current) {
          receipt.processAbsent = true;
          this.cleaned.set(id, receipt);
          continue;
        }
        if (!this.same(owned, current)) invalid();
        if (current.running) {
          if (remaining() < 1000) throw new Error('cleanup deadline');
          receipt.stopRequested = true;
          const stopped = await this.driver.stop(
            id,
            Math.min(5, Math.floor(remaining() / 1000)),
            remaining(),
          );
          receipt.forceInvoked = stopped.forced;
          if (stopped.forced === true) receipt.outcome = 'FORCED';
          current = await this.driver.inspect(id, remaining());
        }
        if (!current || !this.same(owned, current))
          throw new AppError(409, 'LOCAL_EVIDENCE_INVALID', 'Bukti lab tidak cocok');
        receipt.processAbsent = !current.running;
        if (receipt.forceInvoked === true || current.forced === true) receipt.outcome = 'FORCED';
        else if (
          !current.running &&
          current.exitCode === 0 &&
          receipt.forceInvoked === false &&
          current.forced === false
        ) {
          const pg = owned.name === this.target.postgresName;
          const evidence = pg
            ? await this.driver.postgresShutdownEvidence(id, remaining())
            : { controlClean: true, portClosed: null };
          receipt.portClosed = evidence.portClosed;
          if (evidence.controlClean && (!pg || evidence.portClosed === true))
            receipt.outcome = 'NORMAL';
        }
      } catch {
        /* Retain selected receipt; no retry, guessed stop or raw output. */
      }
      this.cleaned.set(id, receipt);
    }
    return [
      ...this.cleaned.values(),
      ...[...this.pending.values()].map((attempt): CleanupReceipt => ({
        id: null,
        name: attempt.name,
        stopRequested: false,
        forceInvoked: null,
        processAbsent: null,
        portClosed: null,
        outcome: 'UNVERIFIED',
      })),
    ].map((r) => structuredClone(r));
  }
}

export class Aud01ClamScanner {
  constructor(
    readonly supervisor: Aud01OwnedSupervisor,
    readonly definitionVolume: string,
  ) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(definitionVolume)) invalid();
  }
  async scan(
    file: PrivateFileLease,
    binding: ReportFileBinding,
    receiptNonce: string,
  ): Promise<ReportFileEvidence['scan']> {
    reportFileBinding.parse(binding);
    return this.executeScan(file, binding, receiptNonce);
  }
  async scanCore(file: PrivateFileLease, binding: PrivateCsvBinding, receiptNonce: string) {
    coreFileBinding.parse(binding);
    return this.executeScan(file, binding, receiptNonce);
  }
  private async executeScan(
    file: PrivateFileLease,
    binding: ReportFileBinding | PrivateCsvBinding,
    receiptNonce: string,
  ): Promise<ReportFileEvidence['scan']> {
    z.string().uuid().parse(receiptNonce);
    const target = this.supervisor.target;
    const name = 'tbpsr-aud01-scan-' + target.run + '-' + receiptNonce;
    this.supervisor.workBudget(90000);
    await file.assertStable();
    const before = await file.readBounded(1048577);
    if (before.byteLength !== binding.byte_size || digest(before) !== binding.sha256) invalid();
    const timeoutMs = this.supervisor.begin({ name, image: AUD01_CLAM_IMAGE }, 90000);
    const receipt = await this.supervisor.driver.scan({
      name,
      image: AUD01_CLAM_IMAGE,
      run: target.run,
      purpose: 'aud01-inventory',
      file: file.nativePath,
      definitionVolume: this.definitionVolume,
      network: 'none',
      readOnly: true,
      capDrop: 'ALL',
      pull: 'never',
      adoptExisting: false,
      memoryBytes: 4294967296,
      cpus: 1,
      timeoutMs,
      maxOutputBytes: 262144,
    });
    this.supervisor.register(receipt.container, { name, image: AUD01_CLAM_IMAGE });
    const now = this.supervisor.clock(),
      built = /Build time: (.+)/.exec(receipt.stdout),
      timestamp = built ? Date.parse(built[1]!) : NaN;
    if (
      Buffer.byteLength(receipt.stdout) + Buffer.byteLength(receipt.stderr) > 262144 ||
      receipt.detectedMime !== 'text/csv' ||
      receipt.container.running ||
      receipt.container.exitCode !== 0 ||
      receipt.container.forced !== false ||
      !/ClamAV 1\.5\.4\/(\d+)\//.test(receipt.stdout) ||
      !Number.isFinite(timestamp) ||
      timestamp > now ||
      now - timestamp > 86400000 ||
      !receipt.stdout.includes('Verification OK.') ||
      !/Scanned files:\s+1\b/.test(receipt.stdout) ||
      !/Infected files:\s+0\b/.test(receipt.stdout) ||
      !receipt.stdout.includes('/source.bin: OK') ||
      /WARNING|ERROR|Skipped/i.test(receipt.stderr + receipt.stdout)
    )
      invalid();
    this.supervisor.workBudget();
    await file.assertStable();
    const after = await file.readBounded(1048577);
    if (after.byteLength !== binding.byte_size || digest(after) !== binding.sha256) invalid();
    return {
      receipt_id: z.string().uuid().parse(receipt.receiptId),
      binding_hash: digest(stable(binding)),
      sha256: binding.sha256,
      byte_size: binding.byte_size,
      detected_mime: 'text/csv',
      provider: 'ClamAV',
      engine_version: '1.5.4',
      clean: true,
      signature_verified: true,
      scanned_at: new Date(now).toISOString(),
      definition_at: new Date(timestamp).toISOString(),
    };
  }
}

const coreFileBinding = z
  .object({
    run_id: z.string().uuid(),
    company_id: z.string().uuid(),
    warehouse_id: z.string().uuid(),
    source_hash: z.string().regex(/^[a-f0-9]{64}$/),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    byte_size: z.number().int().positive().max(1048576),
    media_type: z.literal('text/csv'),
  })
  .strict();

async function withPrivateFile<T>(
  supervisor: Aud01OwnedSupervisor,
  filesystem: Aud01PrivateFilesystemDriver,
  relative: string,
  mode: 'NEW' | 'READ',
  work: (file: PrivateFileLease) => Promise<T>,
) {
  supervisor.workBudget();
  if (!filesystem.configured()) return unavailable();
  const root = await filesystem.openCheckedRoot(supervisor.target.privateRoot);
  try {
    await root.assertBound(supervisor.target.privateRoot);
    const file = await root.open(relative, mode);
    try {
      if (
        path.normalize(file.nativePath) !==
        path.join(supervisor.target.privateRoot, ...relative.split('/'))
      )
        invalid();
      await file.assertStable();
      const result = await work(file);
      await file.assertStable();
      await root.assertBound(supervisor.target.privateRoot);
      supervisor.workBudget();
      return result;
    } finally {
      await file.close();
    }
  } finally {
    await root.close();
  }
}

// Core run files retain their own binding. They are not report_jobs and must
// never fabricate job/attachment/requester IDs to reuse a report-file shape.
export class Aud01CoreRunFiles extends PrivateReconciliationFiles {
  constructor(
    readonly supervisor: Aud01OwnedSupervisor,
    readonly filesystem: Aud01PrivateFilesystemDriver,
    readonly scanner: Aud01ClamScanner,
    readonly nonce: () => string,
  ) {
    super();
    if (scanner.supervisor !== supervisor) invalid();
  }
  override configured() {
    try {
      this.supervisor.workBudget();
      return this.filesystem.configured();
    } catch {
      return false;
    }
  }
  private key(binding: PrivateCsvBinding) {
    const b = coreFileBinding.parse(binding);
    return [
      b.company_id,
      'inventory-reconciliation-runs',
      b.run_id,
      digest(stable(b)) + '.csv',
    ].join('/');
  }
  override async stageAndVerify(raw: PrivateCsvBinding, bytes: Uint8Array): Promise<void> {
    const binding = coreFileBinding.parse(raw),
      copy = Buffer.from(bytes);
    if (copy.byteLength !== binding.byte_size || digest(copy) !== binding.sha256) invalid();
    await withPrivateFile(
      this.supervisor,
      this.filesystem,
      this.key(binding),
      'NEW',
      async (file) => {
        await file.writeNew(copy);
        await file.sync();
      },
    );
    await this.readAndVerify(binding);
  }
  override async readAndVerify(raw: PrivateCsvBinding): Promise<VerifiedPrivateCsv> {
    const binding = coreFileBinding.parse(raw);
    return withPrivateFile(
      this.supervisor,
      this.filesystem,
      this.key(binding),
      'READ',
      async (file) => {
        const scan = await this.scanner.scanCore(file, binding, this.nonce());
        const bytes = Buffer.from(await file.readBounded(1048577));
        if (
          bytes.byteLength !== binding.byte_size ||
          digest(bytes) !== binding.sha256 ||
          scan.binding_hash !== digest(stable(binding))
        )
          invalid();
        return { binding, bytes, scan };
      },
    );
  }
}

export class Aud01LocalReportFiles extends PrivateReconciliationReportFiles {
  constructor(
    readonly supervisor: Aud01OwnedSupervisor,
    readonly filesystem: Aud01PrivateFilesystemDriver,
    readonly scanner: Aud01ClamScanner,
    readonly capabilities: InventoryReconciliationCapabilities,
    readonly nonce: () => string,
  ) {
    super();
    if (scanner.supervisor !== supervisor) invalid();
  }
  override configured() {
    try {
      this.supervisor.workBudget();
      return this.filesystem.configured() && this.capabilities.configured();
    } catch {
      return false;
    }
  }
  private key(b: ReportFileBinding) {
    reportFileBinding.parse(b);
    return [
      b.company_id,
      'inventory-reconciliation',
      b.job_id,
      b.attachment_id + '-' + digest(stable(b)) + '.csv',
    ].join('/');
  }
  private async withFile<T>(
    b: ReportFileBinding,
    mode: 'NEW' | 'READ',
    work: (file: PrivateFileLease) => Promise<T>,
  ) {
    const relative = this.key(b);
    if (!this.configured()) return unavailable();
    return withPrivateFile(this.supervisor, this.filesystem, relative, mode, work);
  }
  override async stage(b: ReportFileBinding, bytes: Uint8Array): Promise<void> {
    b = reportFileBinding.parse(b);
    const copy = Buffer.from(bytes);
    if (copy.byteLength !== b.byte_size || copy.byteLength > 1048576 || digest(copy) !== b.sha256)
      invalid();
    await this.withFile(b, 'NEW', async (file) => {
      await file.writeNew(copy);
      await file.sync();
    });
  }
  override async readAndVerify(b: ReportFileBinding): Promise<ReportFileEvidence> {
    b = reportFileBinding.parse(b);
    return this.withFile(b, 'READ', async (file) => {
      const scan = await this.scanner.scan(file, b, this.nonce()),
        bytes = Buffer.from(await file.readBounded(1048577));
      const result = { binding: structuredClone(b), bytes, scan };
      verifyReportFile(result, b, bytes, new Date(this.supervisor.clock()));
      return result;
    });
  }
  override issue(c: ReportCapabilityContext, now: number) {
    this.supervisor.workBudget();
    return this.capabilities.issue(c, now);
  }
  override verify(c: ReportCapabilityContext, until: number, signature: string, now: number) {
    this.supervisor.workBudget();
    this.capabilities.verify(c, until, signature, now);
  }
}
