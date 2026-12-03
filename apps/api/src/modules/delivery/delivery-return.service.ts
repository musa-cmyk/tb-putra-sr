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
import {
  InventoryPostingService,
  type TransferPostingPair,
} from '../inventory/inventory-posting.service.js';
import { lockTransferPostingOrganizations } from '../inventory/stock-transfer-organization-guard.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';

// DLV-08 / DLV-10 / DLV-11 (Lock API; workflow 03-E step 09 "stock kembali hanya setelah physical
// return verified"; Owner decision 2026-11-30: goods that come back become free stock, the
// customer is settled later through sales returns/refunds).
// - Fail: the trip ends with nothing delivered; a reason is recorded, the goods stay in transit.
// - Return to warehouse: every undelivered quantity (dispatched - delivered) moves from IN_TRANSIT
//   back to the sale line's warehouse location as zero-sum DELIVERY_RETURN pairs (the cost goes
//   back with it). It is not reserved again: it is ordinary stock that can be sold to anyone.
// - Close: a fully delivered or returned surat jalan is closed; nothing changes after that.

type Trx = Transaction<DatabaseSchema>;
const uuid = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu,
    'ID tidak valid',
  );
const version = z.number().int().positive().max(2147483646);
export const deliveryFailInput = z
  .object({
    expected_version: version,
    outcome: z.literal('FAILED'),
    reason_code_id: uuid,
    note: z
      .string()
      .transform((v) => v.normalize('NFC').trim())
      .pipe(z.string().min(1).max(500))
      .nullish()
      .transform((v) => v ?? null),
  })
  .strict();
export const deliveryVersionInput = z.object({ expected_version: version }).strict();

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;
const record = (value: object) => JSON.parse(JSON.stringify(value)) as Record<string, JsonValue>;
const conflict = (message: string, retryable = false) =>
  new AppError(409, 'STATE_CONFLICT', message, retryable);

type Head = {
  id: string;
  branch_id: string;
  document_no: string;
  status: string;
  version_no: number;
  source_warehouse_id: string;
};

@Injectable()
export class DeliveryReturnService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
    @Inject(AuditService) readonly audit: AuditService,
    @Inject(OutboxService) readonly outbox: OutboxService,
    @Inject(IdempotencyService) readonly idempotency: IdempotencyService,
    @Inject(InventoryPostingService) readonly posting: InventoryPostingService,
  ) {}

  private async transaction<T>(work: (trx: Trx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.db.transaction().setIsolationLevel('read committed').execute(work);
      } catch (error) {
        const e = error as { code?: string; constraint?: string };
        if (attempt < 2 && e.code === '23505' && e.constraint === 'idempotency_keys_scope_key_uq')
          continue;
        if (e.code === '40001' || e.code === '40P01' || e.code === '55P03')
          throw conflict('Surat jalan sedang diproses bersamaan; muat ulang lalu coba lagi.', true);
        throw error;
      }
    }
  }

  /** Permission, locked header in scope, idempotency claim and version check, in that order. */
  private async start(
    trx: Trx,
    actor: ActorContext,
    key: string,
    id: string,
    permission: string,
    scope: string,
    input: { expected_version: number },
  ) {
    if (!(await this.access.hasPermission(actor, permission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Izin pengiriman diperlukan.');
    const scopes = await this.access.scopes(actor, trx);
    const d = (
      await sql<Head>`SELECT id,branch_id,document_no,status,version_no,source_warehouse_id
        FROM delivery_orders WHERE company_id=${actor.companyId} AND id=${id}::uuid FOR UPDATE`.execute(
        trx,
      )
    ).rows[0];
    if (
      !d ||
      !this.access.isContextAllowed(scopes, actor.companyId, d.branch_id, d.source_warehouse_id)
    )
      throw new AppError(404, 'NOT_FOUND', 'Surat jalan tidak ditemukan.');
    const claim = await this.idempotency.claim(trx, {
      companyId: actor.companyId,
      actorId: actor.userId,
      scope,
      key,
      requestHash: this.idempotency.requestHash({ id, input, actor: actor.userId }),
    });
    if (!claim.replay && d.version_no !== input.expected_version)
      throw new AppError(409, 'VERSION_CONFLICT', 'Surat jalan sudah berubah; muat ulang.');
    return { d, claim };
  }

  private async finish(
    trx: Trx,
    actor: ActorContext,
    claimId: string,
    d: Head,
    event: string,
    result: Record<string, unknown>,
  ) {
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: event,
      entityType: 'delivery_order',
      entityId: d.id,
      requestId: actor.requestId,
      before: record({ status: d.status, version_no: d.version_no }),
      after: record(result),
    });
    await this.outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: 'delivery_order',
      aggregateId: d.id,
      eventType: event,
      requestId: actor.requestId,
      payload: record(result),
    });
    await this.idempotency.complete(trx, {
      id: claimId,
      actorId: actor.userId,
      responseCode: 200,
      responseJson: json(result),
      resourceType: 'delivery_order',
      resourceId: d.id,
    });
    return result;
  }

  /** DLV-08: the trip ended with nothing delivered; the reason is recorded, stock stays in transit. */
  async fail(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const id = uuid.parse(rawId),
      input = deliveryFailInput.parse(raw);
    z.string().min(1).max(128).parse(key);
    return this.transaction(async (trx) => {
      const { d, claim } = await this.start(
        trx,
        actor,
        key,
        id,
        'delivery.attempt.create',
        'delivery.attempt.fail',
        input,
      );
      if (claim.replay) return claim.responseJson;
      if (d.status !== 'OUT_FOR_DELIVERY')
        throw conflict('Kirim gagal hanya bisa dicatat untuk surat jalan yang sedang diantar.');
      const reason = (
        await sql<{
          name: string;
          requires_note: boolean;
        }>`SELECT name,requires_note FROM reason_codes
          WHERE company_id=${actor.companyId} AND id=${input.reason_code_id}::uuid
            AND module='delivery.fail' AND active AND deleted_at IS NULL`.execute(trx)
      ).rows[0];
      if (!reason)
        throw AppError.validation(
          'reason_code_id',
          'REASON_INVALID',
          'Pilih alasan kirim gagal yang tersedia.',
        );
      if (reason.requires_note && !input.note)
        throw AppError.validation('note', 'NOTE_REQUIRED', 'Alasan ini memerlukan catatan.');
      const attempt = (
        await sql<{
          id: string;
        }>`SELECT id FROM delivery_attempts WHERE company_id=${actor.companyId}
          AND delivery_order_id=${id}::uuid AND outcome='IN_PROGRESS' FOR UPDATE`.execute(trx)
      ).rows[0];
      if (!attempt) throw conflict('Percobaan kirim yang sedang berjalan tidak ditemukan.');
      const failureId = randomUUID(),
        at = new Date();
      await sql`INSERT INTO delivery_order_failures(id,company_id,delivery_order_id,attempt_id,
          reason_code_id,note,order_version_before,order_version_after,actor_id,failed_at)
        VALUES(${failureId},${actor.companyId},${id}::uuid,${attempt.id}::uuid,
          ${input.reason_code_id}::uuid,${input.note},${d.version_no},${d.version_no + 1},
          ${actor.userId},${at})`.execute(trx);
      await sql`UPDATE delivery_attempts SET outcome='FAILED',completed_at=${at},
          failure_reason_code_id=${input.reason_code_id}::uuid
        WHERE company_id=${actor.companyId} AND id=${attempt.id}::uuid`.execute(trx);
      await sql`UPDATE delivery_orders SET status='FAILED',version_no=version_no+1,updated_at=now(),
          updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(
        trx,
      );
      return this.finish(trx, actor, claim.id, d, 'delivery.failed', {
        id,
        document_no: d.document_no,
        status: 'FAILED',
        version_no: d.version_no + 1,
        failure_id: failureId,
        reason: reason.name,
        note: input.note,
        failed_at: at.toISOString(),
      });
    });
  }

  /** DLV-10: the undelivered goods are received back at the warehouse as free stock. */
  async returnToWarehouse(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const id = uuid.parse(rawId),
      input = deliveryVersionInput.parse(raw);
    z.string().min(1).max(128).parse(key);
    return this.transaction(async (trx) => {
      const { d, claim } = await this.start(
        trx,
        actor,
        key,
        id,
        'delivery.return',
        'delivery.return',
        input,
      );
      if (claim.replay) return claim.responseJson;
      if (d.status !== 'FAILED' && d.status !== 'PARTIAL_DELIVERED')
        throw conflict('Hanya surat jalan gagal atau terkirim sebagian yang barangnya kembali.');
      const attempt = (
        await sql<{
          id: string;
        }>`SELECT id FROM delivery_attempts WHERE company_id=${actor.companyId}
          AND delivery_order_id=${id}::uuid AND outcome IN('FAILED','PARTIAL_DELIVERED')
          AND return_received_at IS NULL FOR UPDATE`.execute(trx)
      ).rows[0];
      if (!attempt) throw conflict('Percobaan kirim yang barangnya belum kembali tidak ditemukan.');
      const lines = (
        await sql<{
          id: string;
          line_no: number;
          sku_id: string;
          dispatched: string;
          delivered: string;
          stock_location_id: string;
        }>`SELECT x.id,x.line_no,x.sku_id,x.dispatched_qty_base::text AS dispatched,
            x.delivered_qty_base::text AS delivered,s.stock_location_id
          FROM delivery_order_items x
          JOIN sales_order_items s ON s.company_id=x.company_id AND s.id=x.sales_order_item_id
          WHERE x.company_id=${actor.companyId} AND x.delivery_order_id=${id}::uuid
          ORDER BY x.line_no FOR UPDATE OF x`.execute(trx)
      ).rows;
      const back = lines
        .map((l) => ({ ...l, qty: scaled(l.dispatched, 4) - scaled(l.delivered, 4) }))
        .filter((l) => l.qty > 0n)
        .map((l) => ({ ...l, returned: formatted(l.qty, 4) }));
      if (!back.length) throw conflict('Tidak ada barang yang masih dalam perjalanan.');
      const transit = (
        await sql<{ id: string }>`SELECT id FROM stock_locations WHERE company_id=${actor.companyId}
          AND location_type='IN_TRANSIT' AND active=true AND deleted_at IS NULL ORDER BY id`.execute(
          trx,
        )
      ).rows;
      if (transit.length !== 1) throw conflict('Lokasi barang dalam perjalanan tidak ditemukan.');
      const returnId = randomUUID(),
        at = new Date(),
        occurred = at.toISOString();
      const itemIds = back.map(() => randomUUID());
      const pairs: TransferPostingPair[] = [];
      for (const [index, line] of back.entries()) {
        const unit = (
          await sql<{ id: string }>`SELECT unit.id FROM product_skus sku JOIN sku_units unit
            ON unit.company_id=sku.company_id AND unit.sku_id=sku.id AND unit.unit_id=sku.base_unit_id
            AND unit.conversion_to_base=1 AND unit.active=true AND unit.deleted_at IS NULL
            AND unit.effective_from<=now() AND (unit.effective_to IS NULL OR unit.effective_to>now())
            WHERE sku.company_id=${actor.companyId} AND sku.id=${line.sku_id}::uuid`.execute(trx)
        ).rows[0];
        if (!unit) throw conflict('Satuan dasar barang tidak tersedia.');
        const common = {
          posting_type: 'DELIVERY_RETURN' as const,
          sku_id: line.sku_id,
          sku_unit_id: unit.id,
          quantity: line.returned,
          occurred_at: occurred,
          reference_type: 'DELIVERY_RETURN',
          reference_id: returnId,
          reference_line_id: itemIds[index]!,
        };
        pairs.push({
          outbound: { ...common, movement_type: 'TRANSFER_OUT', stock_location_id: transit[0]!.id },
          inbound: {
            ...common,
            movement_type: 'TRANSFER_IN',
            stock_location_id: line.stock_location_id,
          },
        });
      }
      await lockTransferPostingOrganizations(
        trx,
        actor.companyId,
        {
          company_id: actor.companyId,
          source_branch_id: d.branch_id,
          source_warehouse_id: d.source_warehouse_id,
          destination_branch_id: d.branch_id,
          destination_warehouse_id: d.source_warehouse_id,
        },
        pairs.flatMap((p) => [p.outbound, p.inbound]),
      );
      const posted = await this.posting.postTransferPairsWithinTransaction(
        trx,
        actor,
        `delivery-return:${returnId}`,
        pairs,
      );
      await sql`INSERT INTO delivery_order_returns(id,company_id,delivery_order_id,attempt_id,
          inventory_posting_id,order_version_before,order_version_after,actor_id,returned_at)
        VALUES(${returnId},${actor.companyId},${id}::uuid,${attempt.id}::uuid,${posted.posting_id},
          ${d.version_no},${d.version_no + 1},${actor.userId},${at})`.execute(trx);
      for (const [index, line] of back.entries()) {
        await sql`INSERT INTO delivery_order_return_items(id,company_id,delivery_order_return_id,
            delivery_order_item_id,returned_qty_base,transit_ledger_id,warehouse_ledger_id)
          VALUES(${itemIds[index]!},${actor.companyId},${returnId},${line.id}::uuid,
            ${line.returned}::numeric(19,4),${posted.lines[index * 2]!.ledger_id},
            ${posted.lines[index * 2 + 1]!.ledger_id})`.execute(trx);
        await sql`UPDATE delivery_order_items SET returned_qty_base=${line.returned}::numeric(19,4)
          WHERE company_id=${actor.companyId} AND id=${line.id}::uuid`.execute(trx);
      }
      await sql`UPDATE delivery_attempts SET return_received_at=${at}
        WHERE company_id=${actor.companyId} AND id=${attempt.id}::uuid`.execute(trx);
      await sql`UPDATE delivery_orders SET status='RETURNED',version_no=version_no+1,updated_at=now(),
          updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(
        trx,
      );
      return this.finish(trx, actor, claim.id, d, 'delivery.returned', {
        id,
        document_no: d.document_no,
        status: 'RETURNED',
        version_no: d.version_no + 1,
        returned_at: occurred,
        inventory_posting_id: posted.posting_id,
        lines: back.map((l) => ({ line_no: l.line_no, returned_qty_base: l.returned })),
      });
    });
  }

  /** DLV-11: close a surat jalan that is fully delivered or whose leftovers came back. */
  async close(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const id = uuid.parse(rawId),
      input = deliveryVersionInput.parse(raw);
    z.string().min(1).max(128).parse(key);
    return this.transaction(async (trx) => {
      const { d, claim } = await this.start(
        trx,
        actor,
        key,
        id,
        'delivery.close',
        'delivery.close',
        input,
      );
      if (claim.replay) return claim.responseJson;
      if (d.status !== 'DELIVERED' && d.status !== 'RETURNED')
        throw conflict(
          'Surat jalan bisa ditutup setelah semua barang diterima atau sisanya kembali ke gudang.',
        );
      const closureId = randomUUID(),
        at = new Date();
      await sql`INSERT INTO delivery_order_closures(id,company_id,delivery_order_id,
          order_version_before,order_version_after,actor_id,closed_at)
        VALUES(${closureId},${actor.companyId},${id}::uuid,${d.version_no},${d.version_no + 1},
          ${actor.userId},${at})`.execute(trx);
      await sql`UPDATE delivery_orders SET status='CLOSED',version_no=version_no+1,updated_at=now(),
          updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(
        trx,
      );
      return this.finish(trx, actor, claim.id, d, 'delivery.closed', {
        id,
        document_no: d.document_no,
        status: 'CLOSED',
        version_no: d.version_no + 1,
        closed_at: at.toISOString(),
      });
    });
  }
}
