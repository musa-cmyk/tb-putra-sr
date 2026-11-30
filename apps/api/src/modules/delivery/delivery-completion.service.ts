import { createHash, randomUUID } from 'node:crypto';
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
import { InventoryPostingService } from '../inventory/inventory-posting.service.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';
import {
  PRODUCT_IMAGE_MAX_BYTES,
  sniffProductImage,
  type ProductImageMime,
} from '../reference-master/product-image.service.js';

// DLV-09 (Lock API DLV-09/CMD-10; Owner decision 2026-11-26 DLV-01/DLV-03/COST-01): proof of
// delivery is the recipient's name, the server time and one photo. Completing attempt 1 records
// the delivered quantity per line; the delivered quantity leaves the IN_TRANSIT location as a
// SALE_ISSUE at weighted-average cost (that is the sale's cost of goods). Anything not delivered
// stays in transit until it is returned to the warehouse (later slice).

type Trx = Transaction<DatabaseSchema>;
const uuid = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu,
    'ID tidak valid',
  );
const qty = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/u, 'Jumlah harus angka tanpa minus');
export const deliveryCompleteInput = z
  .object({
    expected_version: z.number().int().positive().max(2147483646),
    recipient_name: z
      .string()
      .transform((v) => v.normalize('NFC').trim().replace(/\s+/gu, ' '))
      .pipe(z.string().min(1).max(160)),
    photo_attachment_id: uuid,
    notes: z
      .string()
      .transform((v) => v.normalize('NFC').trim())
      .pipe(z.string().min(1).max(500))
      .nullish()
      .transform((v) => v ?? null),
    items: z
      .array(z.object({ delivery_order_item_id: uuid, delivered_qty: qty }).strict())
      .min(1)
      .max(200),
  })
  .strict();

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
export class DeliveryCompletionService {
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

  private async head(
    trx: Trx,
    actor: ActorContext,
    id: string,
    permissions: string | string[],
    lock: boolean,
  ) {
    let allowed = false;
    for (const permission of Array.isArray(permissions) ? permissions : [permissions])
      if (await this.access.hasPermission(actor, permission, trx)) allowed = true;
    if (!allowed) throw new AppError(403, 'FORBIDDEN', 'Izin pengiriman diperlukan.');
    const scopes = await this.access.scopes(actor, trx);
    const d = (
      await sql<Head>`SELECT id,branch_id,document_no,status,version_no,source_warehouse_id
        FROM delivery_orders WHERE company_id=${actor.companyId} AND id=${id}::uuid
        ${lock ? sql`FOR UPDATE` : sql``}`.execute(trx)
    ).rows[0];
    if (
      !d ||
      !this.access.isContextAllowed(scopes, actor.companyId, d.branch_id, d.source_warehouse_id)
    )
      throw new AppError(404, 'NOT_FOUND', 'Surat jalan tidak ditemukan.');
    return d;
  }

  /** One POD photo (JPEG/PNG/WebP, at most 512 KB) for a surat jalan on the road. */
  async uploadPhoto(actor: ActorContext, key: string, rawId: string, bytes: Buffer) {
    const id = uuid.parse(rawId);
    z.string().min(1).max(128).parse(key);
    if (bytes.length === 0 || bytes.length > PRODUCT_IMAGE_MAX_BYTES)
      throw AppError.validation('photo', 'TOO_LARGE', 'Foto harus ada dan paling besar 512 KB.');
    const mime = sniffProductImage(bytes);
    if (!mime)
      throw AppError.validation('photo', 'UNSUPPORTED', 'Foto harus JPEG, PNG, atau WebP.');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return this.transaction(async (trx) => {
      const d = await this.head(trx, actor, id, 'delivery.complete', true);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'delivery.pod_photo',
        key,
        requestHash: this.idempotency.requestHash({ id, sha256, actor: actor.userId }),
      });
      if (claim.replay) return claim.responseJson;
      if (d.status !== 'OUT_FOR_DELIVERY')
        throw conflict('Foto bukti terima hanya untuk surat jalan yang sedang diantar.');
      const attachment = randomUUID();
      const extension = mime === 'image/jpeg' ? 'jpg' : mime.slice(6);
      await sql`INSERT INTO attachments(id,company_id,storage_key,file_name,mime_type,byte_size,sha256,
          classification,uploaded_by,uploaded_at,created_by,updated_by)
        VALUES(${attachment},${actor.companyId},${`db/delivery-pod/${attachment}`},
          ${`bukti-terima-${d.document_no.replace(/[^A-Za-z0-9-]/gu, '-')}.${extension}`},${mime},
          ${bytes.length},${sha256},'DELIVERY_POD_PHOTO',${actor.userId},now(),${actor.userId},
          ${actor.userId})`.execute(trx);
      await sql`INSERT INTO attachment_contents(company_id,attachment_id,content,created_by)
        VALUES(${actor.companyId},${attachment},${bytes},${actor.userId})`.execute(trx);
      await sql`INSERT INTO delivery_pod_photos(company_id,attachment_id,delivery_order_id,uploaded_by)
        VALUES(${actor.companyId},${attachment},${id}::uuid,${actor.userId})`.execute(trx);
      const result = { attachment_id: attachment, mime_type: mime, byte_size: bytes.length };
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'delivery.pod_photo.uploaded',
        entityType: 'delivery_order',
        entityId: id,
        requestId: actor.requestId,
        before: null,
        after: record({ ...result, sha256 }),
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: json(result),
        resourceType: 'attachment',
        resourceId: attachment,
      });
      return result;
    });
  }

  /** The POD photo of a completed surat jalan (integrity-checked before it is served). */
  async photo(
    actor: ActorContext,
    rawId: string,
  ): Promise<{ bytes: Buffer; mime: ProductImageMime }> {
    const id = uuid.parse(rawId);
    return this.db
      .transaction()
      .setAccessMode('read only')
      .execute(async (trx) => {
        // Readers of the surat jalan, and those who complete deliveries, may see the photo.
        await this.head(trx, actor, id, ['delivery.order.read', 'delivery.complete'], false);
        const row = (
          await sql<{ content: Buffer; mime_type: ProductImageMime; sha256: string }>`SELECT
              c.content,a.mime_type,trim(a.sha256) AS sha256
            FROM delivery_order_completions k
            JOIN proof_of_delivery p ON p.company_id=k.company_id AND p.id=k.proof_of_delivery_id
            JOIN attachments a ON a.company_id=p.company_id AND a.id=p.photo_attachment_id
            JOIN attachment_contents c ON c.company_id=a.company_id AND c.attachment_id=a.id
            WHERE k.company_id=${actor.companyId} AND k.delivery_order_id=${id}::uuid`.execute(trx)
        ).rows[0];
        if (!row) throw new AppError(404, 'NOT_FOUND', 'Foto bukti terima belum ada.');
        const bytes = Buffer.from(row.content);
        if (
          createHash('sha256').update(bytes).digest('hex') !== row.sha256 ||
          sniffProductImage(bytes) !== row.mime_type
        )
          throw new AppError(409, 'STATE_CONFLICT', 'Foto bukti terima rusak.');
        return { bytes, mime: row.mime_type };
      });
  }

  /** DLV-09: complete attempt 1 with the recipient, the photo and the delivered quantities. */
  async complete(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const id = uuid.parse(rawId),
      input = deliveryCompleteInput.parse(raw);
    z.string().min(1).max(128).parse(key);
    return this.transaction(async (trx) => {
      const d = await this.head(trx, actor, id, 'delivery.complete', true);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'delivery.complete',
        key,
        requestHash: this.idempotency.requestHash({ id, input, actor: actor.userId }),
      });
      if (claim.replay) return claim.responseJson;
      if (d.version_no !== input.expected_version)
        throw new AppError(409, 'VERSION_CONFLICT', 'Surat jalan sudah berubah; muat ulang.');
      if (d.status !== 'OUT_FOR_DELIVERY')
        throw conflict('Hanya surat jalan yang sedang diantar yang bisa diselesaikan.');
      const photo = (
        await sql<{ attachment_id: string }>`SELECT attachment_id FROM delivery_pod_photos
          WHERE company_id=${actor.companyId} AND attachment_id=${input.photo_attachment_id}::uuid
            AND delivery_order_id=${id}::uuid`.execute(trx)
      ).rows[0];
      if (!photo)
        throw AppError.validation(
          'photo_attachment_id',
          'PHOTO_REQUIRED',
          'Unggah foto bukti terima surat jalan ini dulu.',
        );
      const attempt = (
        await sql<{
          id: string;
        }>`SELECT id FROM delivery_attempts WHERE company_id=${actor.companyId}
          AND delivery_order_id=${id}::uuid AND outcome='IN_PROGRESS' FOR UPDATE`.execute(trx)
      ).rows[0];
      if (!attempt) throw conflict('Percobaan kirim yang sedang berjalan tidak ditemukan.');
      const lines = (
        await sql<{
          id: string;
          line_no: number;
          sku_id: string;
          dispatched: string;
          sales_order_item_id: string;
        }>`SELECT x.id,x.line_no,x.sku_id,x.dispatched_qty_base::text AS dispatched,x.sales_order_item_id
          FROM delivery_order_items x WHERE x.company_id=${actor.companyId}
            AND x.delivery_order_id=${id}::uuid ORDER BY x.line_no FOR UPDATE`.execute(trx)
      ).rows;
      const given = new Map(input.items.map((i) => [i.delivery_order_item_id, i.delivered_qty]));
      if (
        given.size !== input.items.length ||
        given.size !== lines.length ||
        lines.some((l) => !given.has(l.id))
      )
        throw AppError.validation('items', 'ALL_LINES', 'Isi jumlah diterima untuk setiap barang.');
      const answered = lines.map((l) => {
        const delivered = scaled(given.get(l.id)!, 4);
        if (delivered > scaled(l.dispatched, 4))
          throw AppError.validation(
            'items',
            'MORE_THAN_DISPATCHED',
            'Jumlah diterima tidak boleh melebihi jumlah yang berangkat.',
          );
        return {
          ...l,
          delivered: formatted(delivered, 4),
          full: delivered === scaled(l.dispatched, 4),
        };
      });
      if (answered.every((l) => scaled(l.delivered, 4) === 0n))
        throw AppError.validation(
          'items',
          'NOTHING_DELIVERED',
          'Bila tidak ada barang yang diterima, catat sebagai kirim gagal.',
        );
      const status = answered.every((l) => l.full) ? 'DELIVERED' : 'PARTIAL_DELIVERED';
      const transit = (
        await sql<{ id: string }>`SELECT id FROM stock_locations WHERE company_id=${actor.companyId}
          AND location_type='IN_TRANSIT' AND active=true AND deleted_at IS NULL ORDER BY id`.execute(
          trx,
        )
      ).rows;
      if (transit.length !== 1) throw conflict('Lokasi barang dalam perjalanan tidak ditemukan.');
      const completionId = randomUUID(),
        podId = randomUUID(),
        at = new Date(),
        occurred = at.toISOString();
      const itemIds = answered.map(() => randomUUID());
      const issued = answered.filter((l) => scaled(l.delivered, 4) > 0n);
      for (const line of issued)
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`inventory-balance:${actor.companyId}:${transit[0]!.id}:${line.sku_id}`},0))`.execute(
          trx,
        );
      const stock = await this.posting.postBatchWithinTransaction(
        trx,
        actor,
        `delivery-complete:${completionId}`,
        issued.map((line) => ({
          posting_type: 'SALE_ISSUE' as const,
          movement_type: 'SALE_ISSUE' as const,
          stock_location_id: transit[0]!.id,
          sku_id: line.sku_id,
          quantity: line.delivered,
          occurred_at: occurred,
          reference_type: 'DELIVERY_COMPLETION',
          reference_id: completionId,
          reference_line_id: itemIds[answered.indexOf(line)]!,
          correlation_id: id,
        })),
      );
      const ledger = (
        await sql<{ id: string; reference_line_id: string; value_delta: string | null }>`SELECT id,
            reference_line_id,value_delta::text FROM inventory_ledger
          WHERE company_id=${actor.companyId} AND inventory_posting_id=${stock.posting_id}::uuid
          ORDER BY sequence_no`.execute(trx)
      ).rows;
      const byLine = new Map(ledger.map((g) => [g.reference_line_id, g]));
      await sql`INSERT INTO delivery_order_completions(id,company_id,delivery_order_id,attempt_id,
          proof_of_delivery_id,inventory_posting_id,result_status,order_version_before,order_version_after,
          actor_id,completed_at)
        VALUES(${completionId},${actor.companyId},${id}::uuid,${attempt.id}::uuid,${podId},
          ${stock.posting_id},${status},${d.version_no},${d.version_no + 1},${actor.userId},${at})`.execute(
        trx,
      );
      for (const [index, line] of answered.entries())
        await sql`INSERT INTO delivery_order_completion_items(id,company_id,delivery_order_completion_id,
            delivery_order_item_id,delivered_qty_base,issue_ledger_id)
          VALUES(${itemIds[index]!},${actor.companyId},${completionId},${line.id}::uuid,
            ${line.delivered}::numeric(19,4),${byLine.get(itemIds[index]!)?.id ?? null})`.execute(
          trx,
        );
      await sql`INSERT INTO proof_of_delivery(id,company_id,created_by,updated_by,delivery_attempt_id,
          recipient_name,received_at,photo_attachment_id,notes)
        VALUES(${podId},${actor.companyId},${actor.userId},${actor.userId},${attempt.id}::uuid,
          ${input.recipient_name},${at},${photo.attachment_id}::uuid,${input.notes})`.execute(trx);
      // Lines with nothing delivered keep 0 (their quantity stays in transit for the return).
      for (const line of issued)
        await sql`UPDATE delivery_order_items SET delivered_qty_base=${line.delivered}::numeric(19,4)
          WHERE company_id=${actor.companyId} AND id=${line.id}::uuid`.execute(trx);
      await sql`UPDATE delivery_attempts SET outcome=${status},completed_at=${at}
        WHERE company_id=${actor.companyId} AND id=${attempt.id}::uuid`.execute(trx);
      await sql`UPDATE delivery_orders SET status=${status},version_no=version_no+1,updated_at=now(),
          updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(
        trx,
      );
      const cogs = ledger.every((g) => g.value_delta !== null)
        ? formatted(
            ledger.reduce((sum, g) => sum - scaled(g.value_delta!, 2), 0n),
            2,
          )
        : null;
      const result = {
        id,
        document_no: d.document_no,
        status,
        version_no: d.version_no + 1,
        proof_of_delivery_id: podId,
        recipient_name: input.recipient_name,
        received_at: occurred,
        inventory_posting_id: stock.posting_id,
        cost_of_goods_sold: cogs,
        lines: answered.map((l) => ({
          line_no: l.line_no,
          dispatched_qty_base: l.dispatched,
          delivered_qty_base: l.delivered,
        })),
      };
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'delivery.completed',
        entityType: 'delivery_order',
        entityId: id,
        requestId: actor.requestId,
        before: record({ status: d.status, version_no: d.version_no }),
        after: record(result),
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'delivery_order',
        aggregateId: id,
        eventType: 'delivery.completed',
        requestId: actor.requestId,
        payload: record(result),
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: json(result),
        resourceType: 'delivery_order',
        resourceId: id,
      });
      return result;
    });
  }
}
