import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../common/contracts.js';
import {
  reportFileBinding,
  type ReportCapabilityContext,
  type PrivateReconciliationReportFiles,
} from './reconciliation-report.files.js';
import { stable } from './reconciliation.schemas.js';

const contextSchema = z
  .object({
    binding: reportFileBinding,
    actor_id: z.string().uuid(),
    session_id: z.string().uuid(),
    security_epoch: z.number().int().nonnegative(),
  })
  .strict();
const TTL_MS = 300000;

// Pure server-side capability component, NOT a file/scanner/Auth adapter or grant.
// Not registered in any module. No environment/file reads or key generation.
// A real private-file adapter must obtain an authorized per-lab secret and still
// perform all current authorization/parent/byte/scanner checks on every access.
export class InventoryReconciliationCapabilities implements Pick<
  PrivateReconciliationReportFiles,
  'issue' | 'verify'
> {
  private key: Buffer | undefined;
  constructor(key?: Uint8Array) {
    if (key !== undefined) {
      if (key.byteLength !== 32)
        throw new AppError(
          409,
          'DEPENDENCY_UNAVAILABLE',
          'Kunci capability belum memenuhi kontrak',
        );
      this.key = Buffer.from(key);
    }
  }
  private invalid(): never {
    throw new AppError(403, 'FORBIDDEN', 'Instruksi file tidak lagi sah');
  }
  configured(): boolean {
    return this.key !== undefined;
  }
  private message(raw: ReportCapabilityContext, until: number, now: number) {
    const context = contextSchema.safeParse(raw);
    if (
      !context.success ||
      !Number.isSafeInteger(now) ||
      now < 0 ||
      now > Number.MAX_SAFE_INTEGER - TTL_MS ||
      !Number.isSafeInteger(until) ||
      until <= now ||
      until > now + TTL_MS ||
      context.data.actor_id.toLowerCase() !== context.data.binding.requested_by.toLowerCase()
    )
      return this.invalid();
    // Domain separation prevents reusing this signature for upload, another
    // report family, or any capability with a different binding/session/epoch.
    return stable({ purpose: 'AUD01_PRIVATE_DOWNLOAD_V1', context: context.data, until });
  }
  private mac(message: string) {
    if (!this.key)
      throw new AppError(409, 'DEPENDENCY_UNAVAILABLE', 'Penandatangan capability belum tersedia');
    return createHmac('sha256', this.key).update(message).digest();
  }
  issue(context: ReportCapabilityContext, now: number) {
    const until = now + TTL_MS;
    const signature = this.mac(this.message(context, until, now)).toString('hex');
    return { until, signature };
  }
  verify(context: ReportCapabilityContext, until: number, signature: string, now: number): void {
    if (!/^[a-f0-9]{64}$/.test(signature)) this.invalid();
    const expected = this.mac(this.message(context, until, now));
    if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) this.invalid();
  }
  destroy(): void {
    this.key?.fill(0);
    this.key = undefined;
    // This clears only the owned Buffer; no claim of whole-process RAM erasure.
  }
}
