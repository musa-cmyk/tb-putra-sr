import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import {
  PurchasingKernel,
  current,
  conflict,
  json,
  type PurchasingRecord,
  type PurchasingTransaction,
} from './purchasing-kernel.service.js';

export const receiptPolicySchema = z
  .object({
    batch_required: z.boolean(),
    expiry_required: z.boolean(),
    effective_from: z.string().datetime({ offset: true }),
    effective_to: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();
@Injectable()
export class SkuReceiptPolicyService {
  constructor(private readonly kernel: PurchasingKernel) {}
  async authorize(
    trx: PurchasingTransaction,
    actor: ActorContext,
    permission: string,
    skuId: string,
  ) {
    await this.kernel.authorize(trx, actor, permission);
    if (!(await this.kernel.access.hasCompanyScope(actor, trx)))
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Receipt policy requires company scope');
    if (
      !(
        await sql`SELECT id FROM product_skus WHERE company_id=${actor.companyId} AND id=${skuId} AND deleted_at IS NULL FOR SHARE`.execute(
          trx,
        )
      ).rows.length
    )
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'SKU not found');
  }
  async list(actor: ActorContext, skuId: string) {
    return this.kernel.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'master.sku_receipt_policy.read', skuId);
      const result =
        await sql<PurchasingRecord>`SELECT *,active AND deleted_at IS NULL AND effective_from<=statement_timestamp() AND (effective_to IS NULL OR effective_to>statement_timestamp()) AS currently_effective
      FROM sku_receipt_policies WHERE company_id=${actor.companyId} AND sku_id=${skuId} ORDER BY effective_from,id`.execute(
          trx,
        );
      return json({ items: result.rows }) as PurchasingRecord;
    });
  }
  async save(
    actor: ActorContext,
    skuId: string,
    key: string,
    input: z.infer<typeof receiptPolicySchema>,
    id?: string,
    expected?: number,
  ) {
    const permission = `master.sku_receipt_policy.${id ? 'update' : 'create'}`;
    return this.kernel.command(
      actor,
      permission,
      key,
      'receipt-policy.save',
      { skuId, id: id ?? null, expected: expected ?? null, input },
      (trx) => this.authorize(trx, actor, permission, skuId),
      async (trx) => {
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`sku-receipt-policy:${actor.companyId}:${skuId}`},0))`.execute(
          trx,
        );
        if (
          input.effective_to !== null &&
          new Date(input.effective_to) <= new Date(input.effective_from)
        )
          throw AppError.validation(
            'effective_to',
            'INVALID_PERIOD',
            'Policy end must be after start',
          );
        if (id) {
          const previous = (
            await sql<{
              version_no: number;
            }>`SELECT version_no FROM sku_receipt_policies WHERE company_id=${actor.companyId} AND sku_id=${skuId} AND id=${id} FOR UPDATE`.execute(
              trx,
            )
          ).rows[0];
          if (!previous) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Receipt policy not found');
          current(previous, expected!);
        }
        const policyId = id ?? randomUUID();
        const overlapping =
          await sql`SELECT id FROM sku_receipt_policies WHERE company_id=${actor.companyId} AND sku_id=${skuId} AND id<>${policyId} AND active AND deleted_at IS NULL
        AND tstzrange(effective_from,effective_to,'[)') && tstzrange(${input.effective_from}::timestamptz,${input.effective_to}::timestamptz,'[)')`.execute(
            trx,
          );
        if (overlapping.rows.length) conflict('Receipt policy effective periods overlap');
        const result = id
          ? await sql<PurchasingRecord>`UPDATE sku_receipt_policies SET batch_required=${input.batch_required},expiry_required=${input.expiry_required},effective_from=${input.effective_from},effective_to=${input.effective_to},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id} RETURNING *`.execute(
              trx,
            )
          : await sql<PurchasingRecord>`INSERT INTO sku_receipt_policies(id,company_id,sku_id,batch_required,expiry_required,effective_from,effective_to,created_by) VALUES(${policyId},${actor.companyId},${skuId},${input.batch_required},${input.expiry_required},${input.effective_from},${input.effective_to},${actor.userId}) RETURNING *`.execute(
              trx,
            );
        const row = json(result.rows[0]) as PurchasingRecord;
        await this.kernel.evidence(
          trx,
          actor,
          'master.sku_receipt_policy',
          policyId,
          id ? 'master.sku_receipt_policy.updated' : 'master.sku_receipt_policy.created',
          row,
        );
        return row;
      },
    );
  }
  async deactivate(actor: ActorContext, skuId: string, id: string, key: string, expected: number) {
    return this.kernel.command(
      actor,
      'master.sku_receipt_policy.deactivate',
      key,
      'receipt-policy.deactivate',
      { skuId, id, expected },
      (trx) => this.authorize(trx, actor, 'master.sku_receipt_policy.deactivate', skuId),
      async (trx) => {
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`sku-receipt-policy:${actor.companyId}:${skuId}`},0))`.execute(
          trx,
        );
        const previous = (
          await sql<{
            version_no: number;
          }>`SELECT version_no FROM sku_receipt_policies WHERE company_id=${actor.companyId} AND sku_id=${skuId} AND id=${id} FOR UPDATE`.execute(
            trx,
          )
        ).rows[0];
        if (!previous) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Receipt policy not found');
        current(previous, expected);
        const row = json(
          (
            await sql<PurchasingRecord>`UPDATE sku_receipt_policies SET active=false,version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id} RETURNING *`.execute(
              trx,
            )
          ).rows[0],
        ) as PurchasingRecord;
        await this.kernel.evidence(
          trx,
          actor,
          'master.sku_receipt_policy',
          id,
          'master.sku_receipt_policy.deactivated',
          row,
        );
        return row;
      },
    );
  }
}
