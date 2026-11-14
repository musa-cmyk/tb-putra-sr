import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';

// SIP-06 (Owner 2026-11-14): an unposted draft receipt holds cash closing until it is posted or
// cancelled. Cancel = DRAFT -> FAILED with a reason, only by the drawer's own cashier while the
// drawer is OPEN (database guards 000058/000068). Nothing else on the receipt changes.
export const PAYMENT_CANCEL_REASON_MODULE = 'payment.cancel';
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
export const paymentReceiptCancelInput = z
  .object({
    expected_version: z.number().int().positive().max(2147483646),
    reason_code_id: uuid,
    note: z.string().trim().min(1).max(1000).optional(),
  })
  .strict();
type Trx = Transaction<DatabaseSchema>;
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Record<string, JsonValue>;

@Injectable()
export class PaymentReceiptCancelService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AccessPolicyService) private readonly access: AccessPolicyService,
    @Inject(IdempotencyService) private readonly idempotency: IdempotencyService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  private async authorize(trx: Trx, actor: ActorContext) {
    if (!(await this.access.hasPermission(actor, 'payment.receipt.cancel', trx)))
      throw new AppError(403, 'FORBIDDEN', 'Izin membatalkan draf struk diperlukan.');
    return this.access.scopes(actor, trx);
  }

  reasons(actor: ActorContext) {
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor);
      return (
        await sql<{
          id: string;
          name: string;
          requires_note: boolean;
        }>`SELECT id,name,requires_note FROM reason_codes WHERE company_id=${actor.companyId}
          AND module=${PAYMENT_CANCEL_REASON_MODULE} AND active AND deleted_at IS NULL ORDER BY name,id`.execute(
          trx,
        )
      ).rows;
    });
  }

  async cancel(actor: ActorContext, key: string, rawId: string, body: unknown) {
    const id = uuid.parse(rawId),
      input = paymentReceiptCancelInput.parse(body);
    z.string().min(1).max(128).parse(key);
    try {
      return await this.db.transaction().execute(async (trx) => {
        const scopes = await this.authorize(trx, actor);
        const claim = await this.idempotency.claim(trx, {
          companyId: actor.companyId,
          actorId: actor.userId,
          scope: 'payment.receipt.cancel',
          key,
          requestHash: this.idempotency.requestHash({ actor: actor.userId, id, input }),
        });
        if (claim.replay) {
          if (claim.resourceId !== id)
            throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Kunci terikat pada struk lain.');
          return claim.responseJson;
        }
        const row = (
          await sql<{
            id: string;
            branch_id: string;
            document_no: string;
            status: string;
            version_no: number;
            cash_session_id: string | null;
            cashier_id: string | null;
            counter_id: string | null;
          }>`SELECT r.id,r.branch_id,r.document_no,r.status,r.version_no,r.cash_session_id,s.cashier_id,s.counter_id
            FROM payment_receipts r LEFT JOIN cash_sessions s ON s.company_id=r.company_id AND s.id=r.cash_session_id
            WHERE r.company_id=${actor.companyId} AND r.id=${id}::uuid FOR UPDATE OF r NOWAIT`.execute(
            trx,
          )
        ).rows[0];
        if (
          !row ||
          row.cashier_id !== actor.userId ||
          !this.access.isContextAllowed(
            scopes,
            actor.companyId,
            row.branch_id,
            null,
            row.counter_id,
          )
        )
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Struk tidak ditemukan.');
        if (row.version_no !== input.expected_version)
          throw new AppError(409, 'VERSION_CONFLICT', 'Versi struk berubah; muat ulang.');
        if (row.status !== 'DRAFT')
          throw new AppError(409, 'STATE_CONFLICT', 'Hanya draf struk yang dapat dibatalkan.');
        const reason = (
          await sql<{
            id: string;
            requires_note: boolean;
          }>`SELECT id,requires_note FROM reason_codes WHERE company_id=${actor.companyId}
            AND id=${input.reason_code_id}::uuid AND module=${PAYMENT_CANCEL_REASON_MODULE}
            AND active AND deleted_at IS NULL FOR SHARE`.execute(trx)
        ).rows[0];
        if (!reason)
          throw AppError.validation(
            'reason_code_id',
            'INVALID_REASON',
            'Alasan pembatalan tidak tersedia.',
          );
        if (reason.requires_note && !input.note)
          throw AppError.validation('note', 'NOTE_REQUIRED', 'Alasan ini wajib diberi catatan.');
        const updated = (
          await sql<{
            version_no: number;
            cancelled_at: Date;
          }>`UPDATE payment_receipts SET status='FAILED',version_no=version_no+1,cancelled_at=clock_timestamp(),
              cancelled_by=${actor.userId},cancel_reason_code_id=${reason.id},updated_at=clock_timestamp(),
              updated_by=${actor.userId}
            WHERE company_id=${actor.companyId} AND id=${id}::uuid AND version_no=${row.version_no} AND status='DRAFT'
            RETURNING version_no,cancelled_at`.execute(trx)
        ).rows[0];
        if (!updated)
          throw new AppError(409, 'VERSION_CONFLICT', 'Versi struk berubah; muat ulang.');
        const receipt = {
          id,
          document_no: row.document_no,
          status: 'FAILED' as const,
          version_no: updated.version_no,
          cancelled_at: updated.cancelled_at.toISOString(),
          cancel_reason_code_id: reason.id,
        };
        await this.audit.append(trx, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          action: 'payment.receipt.cancelled',
          entityType: 'payment_receipt',
          entityId: id,
          requestId: actor.requestId,
          branchId: row.branch_id,
          before: { status: row.status, version_no: row.version_no },
          after: json({ ...receipt, note: input.note ?? null }),
        });
        await this.outbox.append(trx, {
          companyId: actor.companyId,
          aggregateType: 'payment_receipt',
          aggregateId: id,
          eventType: 'payment.receipt.cancelled',
          requestId: actor.requestId,
          payload: json(receipt),
        });
        await this.idempotency.complete(trx, {
          id: claim.id,
          actorId: actor.userId,
          responseCode: 200,
          responseJson: json(receipt),
          resourceType: 'payment_receipt',
          resourceId: id,
        });
        return receipt;
      });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error) {
        const code = String(error.code);
        if (['55P03', '40P01', '40001'].includes(code))
          throw new AppError(409, 'STATE_CONFLICT', 'Struk sedang diproses; coba lagi.', true);
        if (code === '23514')
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Draf hanya dapat dibatalkan saat kas masih buka.',
          );
      }
      throw error;
    }
  }
}
