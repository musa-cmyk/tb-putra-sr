import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { SalesDraftRuntime } from './sales-draft-runtime.js';
import { parseSalesPosContext, type SalesPosContext } from './sales-draft-authority.js';
import { authorizeSalesCancel, readSalesCancelGrant } from './sales-confirm-authority.js';
import { SalesStockReservationService } from './sales-stock-reservation.service.js';

type Trx = Transaction<DatabaseSchema>;
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
export const salesCancelInput = z
  .object({
    expected_version: z.number().int().positive().max(2147483646),
    reason_code_id: uuid,
    note: z.string().trim().max(2000).optional(),
  })
  .strict();
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as JsonValue;

@Injectable()
export class SalesCancelService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
    @Inject(SalesDraftRuntime) readonly runtime: SalesDraftRuntime,
    @Inject(AuditService) readonly audit: AuditService,
    @Inject(OutboxService) readonly outbox: OutboxService,
    @Inject(IdempotencyService) readonly idempotency: IdempotencyService,
    @Inject(SalesStockReservationService) readonly reservations: SalesStockReservationService,
  ) {}
  async context(actor: ActorContext, rawId: string, rawContext: SalesPosContext) {
    const id = uuid.parse(rawId),
      context = parseSalesPosContext(rawContext);
    return this.db.transaction().execute(async (trx) => {
      await authorizeSalesCancel(trx, actor, this.access, this.runtime, context, id);
      return (
        await sql<{
          id: string;
          name: string;
          requires_note: boolean;
          requires_attachment: boolean;
        }>`SELECT id,name,requires_note,requires_attachment FROM reason_codes WHERE company_id=${actor.companyId} AND module='sales.cancel' AND active ORDER BY name,id`.execute(
          trx,
        )
      ).rows;
    });
  }
  private async transaction<T>(work: (trx: Trx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.db.transaction().setIsolationLevel('serializable').execute(work);
      } catch (error) {
        const e = error as { code?: string; constraint?: string };
        if (
          attempt < 2 &&
          (e.code === '40001' ||
            e.code === '40P01' ||
            (e.code === '23505' && e.constraint === 'idempotency_keys_scope_key_uq'))
        )
          continue;
        if (e.code === '40001' || e.code === '40P01')
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Pesanan berubah bersamaan; muat ulang sebelum membatalkan.',
            true,
          );
        throw error;
      }
    }
  }
  async cancel(
    actor: ActorContext,
    key: string,
    rawId: string,
    raw: unknown,
    rawContext: SalesPosContext,
  ) {
    const id = uuid.parse(rawId),
      input = salesCancelInput.parse(raw),
      context = parseSalesPosContext(rawContext);
    return this.transaction(async (trx) => {
      const grant = await authorizeSalesCancel(trx, actor, this.access, this.runtime, context, id);
      const state = readSalesCancelGrant(grant, trx);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'sales.order.cancel',
        key,
        requestHash: this.idempotency.requestHash({
          id,
          input,
          context,
          actor: actor.userId,
          session: actor.sessionId,
          epoch: actor.securityEpoch,
        }),
      });
      if (claim.replay) {
        if (claim.resourceId !== id)
          throw new AppError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'Receipt pembatalan terikat pesanan berbeda.',
          );
        return claim.responseJson;
      }
      const order = (
        await sql<{
          document_no: string;
          status: string;
          version_no: number;
          payment_status: string;
          posted_at: Date | null;
          posted_by: string | null;
          cancelled_at: Date | null;
        }>`SELECT document_no,status,version_no,payment_status,posted_at,posted_by,cancelled_at FROM sales_orders WHERE company_id=${actor.companyId} AND id=${id}`.execute(
          trx,
        )
      ).rows[0]!;
      if (order.version_no !== input.expected_version)
        throw new AppError(
          409,
          'VERSION_CONFLICT',
          'Versi pesanan berubah; muat ulang sebelum membatalkan.',
        );
      if (
        !['DRAFT', 'CONFIRMED', 'APPROVED'].includes(order.status) ||
        order.payment_status !== 'NOT_STARTED' ||
        order.posted_at ||
        order.posted_by ||
        order.cancelled_at
      )
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Pembatalan tahap ini hanya untuk draf/pesanan terkonfirmasi sebelum pembayaran, posting, dan pemenuhan.',
        );
      const mode = await this.runtime.mode(trx, actor.companyId);
      const marker = (
        await sql`SELECT id FROM audit_logs WHERE company_id=${actor.companyId} AND entity_id=${id} AND action='sales.order.created' AND after_json->>'draft_profile'=${mode.profile}`.execute(
          trx,
        )
      ).rows;
      if (marker.length !== 1)
        throw new AppError(
          409,
          'DEPENDENCY_UNAVAILABLE',
          'Lineage writer demo pesanan tidak tersedia.',
        );
      if (
        (
          await sql`SELECT r.id FROM approval_requests r JOIN sales_manual_price_proposals p ON p.company_id=r.company_id AND p.id=r.subject_id
        WHERE r.company_id=${actor.companyId} AND r.subject_type='sales.manual_price' AND p.sales_order_id=${id} AND r.status IN('PENDING','IN_REVIEW') FOR SHARE OF r,p`.execute(
            trx,
          )
        ).rows.length
      )
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Selesaikan pengajuan harga manual yang masih menunggu sebelum membatalkan pesanan.',
        );
      const reason = (
        await sql<{
          id: string;
          version_no: number;
          requires_note: boolean;
          requires_attachment: boolean;
        }>`SELECT id,version_no,requires_note,requires_attachment FROM reason_codes WHERE company_id=${actor.companyId} AND id=${input.reason_code_id} AND module='sales.cancel' AND active FOR SHARE`.execute(
          trx,
        )
      ).rows[0];
      if (!reason)
        throw AppError.validation(
          'reason_code_id',
          'INVALID_REASON',
          'Pilih alasan pembatalan aktif dalam perusahaan ini.',
        );
      if (reason.requires_note && !input.note)
        throw AppError.validation('note', 'REQUIRED', 'Catatan wajib untuk alasan pembatalan ini.');
      if (reason.requires_attachment)
        throw new AppError(
          409,
          'DEPENDENCY_UNAVAILABLE',
          'Alasan ini memerlukan lampiran; alur lampiran pembatalan belum tersedia.',
        );
      const plan = await this.reservations.planRelease(grant, trx);
      const receipt = {
        id,
        document_no: order.document_no,
        status: 'CANCELLED',
        version_no: order.version_no + 1,
        released_reservation_ids: plan.rows.map((r) => r.id),
        cancellation_only: true,
        synthetic_demo_only: mode.kind === 'DEMO',
      };
      const snapshot = {
        context,
        actor: {
          user_id: actor.userId,
          session_id: actor.sessionId,
          security_epoch: actor.securityEpoch,
        },
        order_version: order.version_no,
        previous_status: order.status,
        as_of: state.asOf,
        reason,
        note: input.note ?? null,
        reservations: plan.rows,
      };
      const hash = this.idempotency.requestHash(snapshot);
      await sql`INSERT INTO sales_order_cancellations(id,company_id,sales_order_id,order_version_before,order_version_after,actor_id,actor_session_id,reason_code_id,cancelled_at,snapshot_json,snapshot_hash,result_json)
        VALUES(${randomUUID()},${actor.companyId},${id},${order.version_no},${receipt.version_no},${actor.userId},${actor.sessionId},${reason.id},${state.asOf}::timestamptz,${JSON.stringify(snapshot)}::jsonb,${hash},${JSON.stringify(receipt)}::jsonb)`.execute(
        trx,
      );
      await this.reservations.release(grant, trx, plan);
      await sql`UPDATE sales_orders SET status='CANCELLED',version_no=${receipt.version_no},cancelled_at=${state.asOf}::timestamptz,cancelled_by=${actor.userId},cancel_reason_code_id=${reason.id},updated_by=${actor.userId},updated_at=now() WHERE company_id=${actor.companyId} AND id=${id} AND version_no=${order.version_no}`.execute(
        trx,
      );
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'sales.order.cancelled',
        entityType: 'sales_order',
        entityId: id,
        requestId: actor.requestId,
        branchId: context.branch_id,
        before: json({ status: order.status, version_no: order.version_no }),
        after: json({ receipt, snapshot_hash: hash }),
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'sales_order',
        aggregateId: id,
        eventType: 'sales.order.cancelled',
        requestId: actor.requestId,
        payload: receipt,
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: json(receipt),
        resourceType: 'sales_order',
        resourceId: id,
      });
      return json(receipt);
    });
  }
}
