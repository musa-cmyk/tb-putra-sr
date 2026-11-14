import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../common/contracts.js';
import { digest, stable } from './reconciliation.schemas.js';

const uuid = z.string().uuid();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const reportFileBinding = z
  .object({
    definition_version: z.literal(1),
    report_code: z.literal('INVENTORY_RECONCILIATION_V1'),
    run_id: uuid,
    job_id: uuid,
    attachment_id: uuid,
    company_id: uuid,
    branch_id: uuid,
    warehouse_id: uuid,
    requested_by: uuid,
    request_session_id: uuid,
    request_security_epoch: z.number().int().nonnegative(),
    source_hash: hash,
    sha256: hash,
    byte_size: z.number().int().positive().max(1048576),
    media_type: z.literal('text/csv'),
    generated_at: z.string().datetime(),
  })
  .strict();
export type ReportFileBinding = z.infer<typeof reportFileBinding>;
export interface ReportFileEvidence {
  binding: ReportFileBinding;
  bytes: Uint8Array;
  scan: {
    receipt_id: string;
    binding_hash: string;
    sha256: string;
    byte_size: number;
    detected_mime: string;
    provider: string;
    engine_version: string;
    clean: boolean;
    signature_verified: boolean;
    scanned_at: string;
    definition_at: string;
  };
}
export interface ReportCapabilityContext {
  binding: ReportFileBinding;
  actor_id: string;
  session_id: string;
  security_epoch: number;
}
// Default denied, no key generation, filesystem, network, scanner or environment
// enable switch. A future trusted adapter must verify actual private bytes and a
// signed scanner receipt freshly, bound to the complete identity below.
@Injectable()
export class PrivateReconciliationReportFiles {
  configured(): boolean {
    return false;
  }
  private unavailable(): never {
    throw new AppError(409, 'DEPENDENCY_UNAVAILABLE', 'Adapter laporan privat belum tersedia');
  }
  stage(_binding: ReportFileBinding, _bytes: Uint8Array): Promise<void> {
    return Promise.resolve().then(() => this.unavailable());
  }
  readAndVerify(_binding: ReportFileBinding): Promise<ReportFileEvidence> {
    return Promise.resolve().then(() => this.unavailable());
  }
  // Capability signing/verification only, no authorization bypass. Bind *current*
  // session/epoch plus all job/attachment/source identities; maximum five minutes.
  issue(_context: ReportCapabilityContext, _now: number): { until: number; signature: string } {
    return this.unavailable();
  }
  verify(
    _context: ReportCapabilityContext,
    _until: number,
    _signature: string,
    _now: number,
  ): void {
    this.unavailable();
  }
}
export function reportStorageKey(b: ReportFileBinding): string {
  reportFileBinding.parse(b);
  return `${b.company_id}/inventory-reconciliation/${b.job_id}/${b.attachment_id}.csv`;
}
export function verifyReportFile(
  actual: ReportFileEvidence,
  expected: ReportFileBinding,
  bytes: Uint8Array,
  now: Date,
): void {
  const parsed = reportFileBinding.safeParse(actual.binding),
    scan = actual.scan;
  const scanned = Date.parse(scan.scanned_at),
    definition = Date.parse(scan.definition_at);
  if (
    !parsed.success ||
    stable(parsed.data) !== stable(expected) ||
    actual.bytes.byteLength !== expected.byte_size ||
    digest(actual.bytes) !== expected.sha256 ||
    digest(bytes) !== expected.sha256 ||
    bytes.byteLength !== expected.byte_size ||
    !uuid.safeParse(scan.receipt_id).success ||
    scan.binding_hash !== digest(stable(expected)) ||
    scan.sha256 !== expected.sha256 ||
    scan.byte_size !== expected.byte_size ||
    scan.detected_mime !== expected.media_type ||
    !scan.provider ||
    !scan.engine_version ||
    !scan.clean ||
    !scan.signature_verified ||
    !Number.isFinite(now.getTime()) ||
    !Number.isFinite(scanned) ||
    !Number.isFinite(definition) ||
    definition > scanned ||
    scanned < Date.parse(expected.generated_at) ||
    scanned > now.getTime() ||
    now.getTime() - scanned > 86400000 ||
    scanned - definition > 86400000
  )
    throw new AppError(409, 'FILE_EVIDENCE_INVALID', 'Bukti file laporan tidak sah');
}
