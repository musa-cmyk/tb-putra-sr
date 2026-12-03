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
import { DocumentNumberService } from '../purchasing/document-number.service.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';
import { addressLines } from '../sales/sales-receipt-print.service.js';

// DLV-02b — surat jalan (Lock API DLV-02 create; DLV-04 cancellation as an explicit command).
// BR-09.01/09.02/09.05/09.11; Owner decision OPERATIONS_POLICY_OWNER_DECISION_2026-11-26 (DLV-03).
// A delivery order is cut from a POSTED delivery sale for any quantity still to deliver; the
// recipient and address are snapshotted; nothing moves in stock or money here — the sale's
// reservations stay until dispatch (later slice). Cancel is allowed only while WAITING.
type Trx = Transaction<DatabaseSchema>;
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
const qty = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/u, 'Jumlah harus angka positif');
const phone = z
  .string()
  .trim()
  .regex(/^\+?[0-9][0-9 -]{5,30}$/u, 'Nomor telepon penerima tidak valid');
export const deliveryCreateInput = z
  .object({
    sales_order_id: uuid,
    delivery_address_id: uuid,
    scheduled_date: z.string().date(),
    recipient_name: z.string().trim().min(1).max(160),
    recipient_phone: phone,
    notes: z.string().trim().min(1).max(500).optional(),
    items: z
      .array(z.object({ sales_order_item_id: uuid, qty }).strict())
      .min(1)
      .max(200),
  })
  .strict();
export const deliveryPrintInput = z
  .object({
    layout: z.literal('A5').default('A5'),
    reason: z
      .string()
      .transform((v) => v.normalize('NFC').trim().replace(/\s+/gu, ' '))
      .pipe(z.string().min(1).max(160))
      .nullish()
      .transform((v) => v ?? null),
  })
  .strict();
export const deliveryCancelInput = z
  .object({
    expected_version: z.number().int().positive().max(2147483646),
    reason_code_id: uuid,
    note: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;
const record = (value: object) => JSON.parse(JSON.stringify(value)) as Record<string, JsonValue>;
const conflict = (message: string, retryable = false) =>
  new AppError(409, 'STATE_CONFLICT', message, retryable);
/** SJ/{KODE_CABANG}/{YYYYMM}/{0001}: per branch, restarting monthly (like SIP-03 invoices). */
export const deliveryNumberTemplate = 'SJ/{BR}/{PERIOD}/{SEQ:4}';

type Sale = {
  id: string;
  branch_id: string;
  document_no: string;
  status: string;
  fulfillment_type: string;
  customer_id: string | null;
  invoice_id: string | null;
  invoice_no: string | null;
  invoice_status: string | null;
  customer_name: string | null;
};
type PlanLine = {
  sales_order_item_id: string;
  line_no: number;
  sku_id: string;
  sku: string;
  name: string;
  unit: string;
  warehouse_id: string;
  sold_qty_base: string;
  planned_qty_base: string;
};

@Injectable()
export class DeliveryOrderService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
    @Inject(AuditService) readonly audit: AuditService,
    @Inject(OutboxService) readonly outbox: OutboxService,
    @Inject(IdempotencyService) readonly idempotency: IdempotencyService,
    @Inject(DocumentNumberService) readonly numbers: DocumentNumberService,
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

  private async permit(trx: Trx, actor: ActorContext, permission: string) {
    if (!(await this.access.hasPermission(actor, permission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Izin surat jalan diperlukan.');
    return this.access.scopes(actor, trx);
  }
  private inScope(
    scopes: Awaited<ReturnType<AccessPolicyService['scopes']>>,
    actor: ActorContext,
    branchId: string,
    warehouseIds: string[],
  ) {
    return warehouseIds.every((w) =>
      this.access.isContextAllowed(scopes, actor.companyId, branchId, w),
    );
  }

  private async sale(trx: Trx, actor: ActorContext, orderId: string, lock: boolean) {
    const sale = (
      await sql<Sale>`SELECT s.id,s.branch_id,s.document_no,s.status,s.fulfillment_type,s.customer_id,
          i.id AS invoice_id,i.document_no AS invoice_no,i.status AS invoice_status,c.name AS customer_name
        FROM sales_orders s
        LEFT JOIN sales_invoices i ON i.company_id=s.company_id AND i.sales_order_id=s.id
        LEFT JOIN customers c ON c.company_id=s.company_id AND c.id=s.customer_id
        WHERE s.company_id=${actor.companyId} AND s.id=${orderId}::uuid
        ${lock ? sql`FOR UPDATE OF s` : sql``}`.execute(trx)
    ).rows[0];
    if (!sale) throw new AppError(404, 'NOT_FOUND', 'Penjualan tidak ditemukan.');
    return sale;
  }
  /** Sold, already planned (non-cancelled delivery orders) and remaining quantity per line. */
  private async lines(trx: Trx, actor: ActorContext, orderId: string) {
    return (
      await sql<PlanLine>`SELECT l.id AS sales_order_item_id,l.line_no,l.sku_id,s.sku,p.name,u.name AS unit,
          sl.warehouse_id,l.qty_base::text AS sold_qty_base,
          (SELECT coalesce(sum(x.planned_qty_base),0) FROM delivery_order_items x
            JOIN delivery_orders d ON d.company_id=x.company_id AND d.id=x.delivery_order_id
            WHERE x.company_id=l.company_id AND x.sales_order_item_id=l.id AND d.status<>'CANCELLED'
          )::numeric(19,4)::text AS planned_qty_base
        FROM sales_order_items l
        JOIN product_skus s ON s.company_id=l.company_id AND s.id=l.sku_id
        JOIN products p ON p.company_id=s.company_id AND p.id=s.product_id
        JOIN units u ON u.company_id=s.company_id AND u.id=s.base_unit_id
        JOIN stock_locations sl ON sl.company_id=l.company_id AND sl.id=l.stock_location_id
        WHERE l.company_id=${actor.companyId} AND l.sales_order_id=${orderId}::uuid
        ORDER BY l.line_no`.execute(trx)
    ).rows.map((l) => ({
      ...l,
      remaining_qty_base: formatted(scaled(l.sold_qty_base, 4) - scaled(l.planned_qty_base, 4), 4),
    }));
  }
  private eligible(sale: Sale) {
    if (sale.fulfillment_type !== 'DELIVERY')
      throw conflict('Surat jalan hanya untuk penjualan yang diantar.');
    if (
      sale.status !== 'POSTED' ||
      !sale.invoice_id ||
      !['POSTED', 'LOCKED'].includes(sale.invoice_status ?? '')
    )
      throw conflict('Surat jalan dibuat dari penjualan yang sudah diposting menjadi faktur.');
    if (!sale.customer_id) throw conflict('Penjualan antar memerlukan pelanggan.');
  }

  /** Form data: remaining quantity per line, the customer's active addresses and a phone. */
  async plan(actor: ActorContext, rawOrderId: string) {
    const orderId = uuid.parse(rawOrderId);
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .setAccessMode('read only')
      .execute(async (trx) => {
        const scopes = await this.permit(trx, actor, 'delivery.order.create');
        const sale = await this.sale(trx, actor, orderId, false);
        const lines = await this.lines(trx, actor, orderId);
        if (
          !this.inScope(
            scopes,
            actor,
            sale.branch_id,
            lines.map((l) => l.warehouse_id),
          )
        )
          throw new AppError(403, 'SCOPE_FORBIDDEN', 'Penjualan ini di luar akses akun Anda.');
        this.eligible(sale);
        const addresses = (
          await sql<{
            id: string;
            label: string;
            address_type: string;
            address_line: string;
            city: string | null;
            is_default: boolean;
            version_no: number;
          }>`SELECT id,label,address_type,address_line,city,is_default,version_no FROM customer_addresses
            WHERE company_id=${actor.companyId} AND customer_id=${sale.customer_id}::uuid
              AND active AND deleted_at IS NULL
            ORDER BY (address_type='DELIVERY') DESC,is_default DESC,label,id`.execute(trx)
        ).rows;
        const contact = (
          await sql<{ name: string; phone: string | null }>`SELECT name,phone FROM customer_contacts
            WHERE company_id=${actor.companyId} AND customer_id=${sale.customer_id}::uuid
              AND active AND deleted_at IS NULL AND phone IS NOT NULL
            ORDER BY is_primary DESC,name,id LIMIT 1`.execute(trx)
        ).rows[0];
        const orders = (
          await sql<{
            id: string;
            document_no: string;
            status: string;
            scheduled_date: string | null;
          }>`SELECT id,document_no,status,to_char(scheduled_date,'YYYY-MM-DD') AS scheduled_date
            FROM delivery_orders WHERE company_id=${actor.companyId} AND sales_order_id=${orderId}::uuid
            ORDER BY created_at,id`.execute(trx)
        ).rows;
        return json({
          sales_order: {
            id: sale.id,
            document_no: sale.document_no,
            invoice_no: sale.invoice_no,
            customer_id: sale.customer_id,
            customer_name: sale.customer_name,
          },
          lines: lines.map(({ warehouse_id: _w, ...l }) => l),
          addresses,
          recipient: contact ? { name: contact.name, phone: contact.phone } : null,
          delivery_orders: orders,
          fully_planned: lines.every((l) => l.remaining_qty_base === '0.0000'),
        });
      });
  }

  async create(actor: ActorContext, key: string, raw: unknown) {
    const input = deliveryCreateInput.parse(raw);
    return this.transaction(async (trx) => {
      const scopes = await this.permit(trx, actor, 'delivery.order.create');
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'delivery.order.create',
        key,
        requestHash: this.idempotency.requestHash({
          input,
          actor: actor.userId,
          session: actor.sessionId,
          epoch: actor.securityEpoch,
        }),
      });
      if (claim.replay) return claim.responseJson;
      // One writer per sale at a time, so two splits cannot both take the same remainder.
      const sale = await this.sale(trx, actor, input.sales_order_id, true);
      const lines = await this.lines(trx, actor, input.sales_order_id);
      if (
        !this.inScope(
          scopes,
          actor,
          sale.branch_id,
          lines.map((l) => l.warehouse_id),
        )
      )
        throw new AppError(403, 'SCOPE_FORBIDDEN', 'Penjualan ini di luar akses akun Anda.');
      this.eligible(sale);
      const byId = new Map(lines.map((l) => [l.sales_order_item_id, l]));
      const picked = input.items.filter((i) => scaled(i.qty, 4) > 0n);
      if (!picked.length)
        throw AppError.validation('items', 'QTY_REQUIRED', 'Isi jumlah kirim minimal satu barang.');
      if (new Set(picked.map((i) => i.sales_order_item_id)).size !== picked.length)
        throw AppError.validation('items', 'DUPLICATE_LINE', 'Satu barang hanya boleh satu baris.');
      for (const item of picked) {
        const line = byId.get(item.sales_order_item_id);
        if (!line)
          throw AppError.validation('items', 'LINE_UNKNOWN', 'Barang bukan dari penjualan ini.');
        if (scaled(item.qty, 4) > scaled(line.remaining_qty_base, 4))
          throw AppError.validation(
            'items',
            'QTY_EXCEEDS_REMAINING',
            `Jumlah kirim ${line.name} melebihi sisa yang belum dikirim (${line.remaining_qty_base}).`,
          );
      }
      const warehouses = new Set(picked.map((i) => byId.get(i.sales_order_item_id)!.warehouse_id));
      if (warehouses.size !== 1)
        throw AppError.validation(
          'items',
          'ONE_WAREHOUSE',
          'Satu surat jalan hanya dari satu gudang; buat surat jalan terpisah per gudang.',
        );
      const warehouseId = [...warehouses][0]!;
      const address = (
        await sql<{
          id: string;
          label: string;
          address_line: string;
          city: string | null;
          province: string | null;
          postal_code: string | null;
          version_no: number;
        }>`SELECT id,label,address_line,city,province,postal_code,version_no FROM customer_addresses
          WHERE company_id=${actor.companyId} AND id=${input.delivery_address_id}::uuid
            AND customer_id=${sale.customer_id}::uuid AND active AND deleted_at IS NULL
          FOR SHARE`.execute(trx)
      ).rows[0];
      if (!address)
        throw AppError.validation(
          'delivery_address_id',
          'ADDRESS_INVALID',
          'Pilih alamat aktif milik pelanggan ini.',
        );
      const today = (
        await sql<{
          day: string;
        }>`SELECT to_char((clock_timestamp() AT TIME ZONE 'Asia/Jakarta')::date,'YYYY-MM-DD') AS day`.execute(
          trx,
        )
      ).rows[0]!.day;
      if (input.scheduled_date < today)
        throw AppError.validation(
          'scheduled_date',
          'DATE_IN_PAST',
          'Tanggal kirim tidak boleh sebelum hari ini.',
        );
      const addressText = [
        address.address_line,
        address.city,
        address.province,
        address.postal_code,
      ]
        .filter((p) => p && p.trim())
        .join(', ');

      const id = randomUUID();
      await this.ensureSequence(trx, actor, sale.branch_id);
      const documentNo = await this.numbers.allocate(
        trx,
        actor,
        sale.branch_id,
        'DELIVERY_ORDER',
        id,
      );
      const items = picked.map((item, index) => {
        const line = byId.get(item.sales_order_item_id)!;
        return {
          id: randomUUID(),
          line_no: index + 1,
          sales_order_item_id: line.sales_order_item_id,
          sku_id: line.sku_id,
          sku: line.sku,
          name: line.name,
          unit: line.unit,
          planned_qty_base: formatted(scaled(item.qty, 4), 4),
          remaining_after: formatted(scaled(line.remaining_qty_base, 4) - scaled(item.qty, 4), 4),
        };
      });
      const snapshot = {
        sales_order: { id: sale.id, document_no: sale.document_no },
        invoice: { id: sale.invoice_id, document_no: sale.invoice_no },
        customer: { id: sale.customer_id, name: sale.customer_name },
        recipient: { name: input.recipient_name, phone: input.recipient_phone },
        address: { id: address.id, version_no: address.version_no, label: address.label },
        address_text: addressText,
        scheduled_date: input.scheduled_date,
        source_warehouse_id: warehouseId,
        items,
        notes: input.notes ?? null,
      };
      await sql`INSERT INTO delivery_orders(id,company_id,branch_id,document_no,status,created_by,updated_by,
          sales_order_id,customer_id,delivery_address_id,scheduled_date,delivery_fee,cod_amount,
          source_warehouse_id,notes)
        VALUES(${id},${actor.companyId},${sale.branch_id}::uuid,${documentNo},'WAITING',${actor.userId},
          ${actor.userId},${sale.id}::uuid,${sale.customer_id}::uuid,${address.id}::uuid,
          ${input.scheduled_date}::date,0,0,${warehouseId}::uuid,${input.notes ?? null})`.execute(
        trx,
      );
      await sql`INSERT INTO delivery_order_creations(id,company_id,delivery_order_id,sales_order_id,
          sales_invoice_id,actor_id,actor_session_id,recipient_name,recipient_phone,address_version,
          address_text,snapshot_json,snapshot_hash)
        VALUES(${randomUUID()},${actor.companyId},${id},${sale.id}::uuid,${sale.invoice_id}::uuid,
          ${actor.userId},${actor.sessionId},${input.recipient_name},${input.recipient_phone},
          ${address.version_no},${addressText},${JSON.stringify(snapshot)}::jsonb,
          ${this.idempotency.requestHash(snapshot)})`.execute(trx);
      for (const item of items)
        await sql`INSERT INTO delivery_order_items(id,company_id,line_no,delivery_order_id,
            sales_order_item_id,sku_id,planned_qty_base)
          VALUES(${item.id},${actor.companyId},${item.line_no},${id},${item.sales_order_item_id}::uuid,
            ${item.sku_id}::uuid,${item.planned_qty_base}::numeric)`.execute(trx);
      const receipt = {
        id,
        document_no: documentNo,
        status: 'WAITING' as const,
        version_no: 1,
        sales_order_id: sale.id,
        invoice_no: sale.invoice_no,
        scheduled_date: input.scheduled_date,
        recipient: snapshot.recipient,
        address_text: addressText,
        items: items.map(({ id: itemId, ...rest }) => ({ id: itemId, ...rest })),
      };
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'delivery.order.created',
        entityType: 'delivery_order',
        entityId: id,
        requestId: actor.requestId,
        before: null,
        after: record(receipt),
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'delivery_order',
        aggregateId: id,
        eventType: 'delivery.order.created',
        requestId: actor.requestId,
        payload: record(receipt),
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: json(receipt),
        resourceType: 'delivery_order',
        resourceId: id,
      });
      return json(receipt);
    });
  }

  /** Branch sequence SJ/{BR}/{YYYYMM}/{0001}, created on first use like the SIP-03 invoices. */
  private async ensureSequence(trx: Trx, actor: ActorContext, branchId: string) {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`f4-number:${actor.companyId}:DELIVERY_ORDER`},0))`.execute(
      trx,
    );
    const current = (
      await sql`SELECT id FROM document_sequences WHERE company_id=${actor.companyId}
        AND document_type='DELIVERY_ORDER' AND (branch_id=${branchId}::uuid OR branch_id IS NULL)
        AND active AND deleted_at IS NULL AND effective_from<=now()
        AND (effective_to IS NULL OR effective_to>now())`.execute(trx)
    ).rows;
    if (!current.length)
      await sql`INSERT INTO document_sequences(id,company_id,branch_id,document_type,prefix_template,
          period_pattern,reset_policy,last_value,effective_from,created_by)
        VALUES(${randomUUID()},${actor.companyId},${branchId}::uuid,'DELIVERY_ORDER',
          ${deliveryNumberTemplate},'YYYYMM','MONTHLY',0,now()-interval '1 millisecond',${actor.userId})`.execute(
        trx,
      );
  }

  /** The delivery order as snapshotted (recipient, address) with its lines; scope-checked. */
  private async loadDocument(
    trx: Trx,
    actor: ActorContext,
    scopes: Awaited<ReturnType<AccessPolicyService['scopes']>>,
    id: string,
    lock = false,
  ) {
    const d = (
      await sql<{
        id: string;
        document_no: string;
        status: string;
        version_no: number;
        branch_id: string;
        source_warehouse_id: string;
        warehouse_name: string;
        scheduled_date: string | null;
        notes: string | null;
        sales_order_id: string;
        sales_document_no: string;
        invoice_no: string;
        customer_name: string | null;
        recipient_name: string;
        recipient_phone: string;
        address_text: string;
        created_at: Date;
        created_by: string;
        cancelled_at: Date | null;
        cancel_reason: string | null;
        cancel_note: string | null;
      }>`SELECT d.id,d.document_no,d.status,d.version_no,d.branch_id,d.source_warehouse_id,
          w.name AS warehouse_name,to_char(d.scheduled_date,'YYYY-MM-DD') AS scheduled_date,d.notes,
          d.sales_order_id,s.document_no AS sales_document_no,i.document_no AS invoice_no,
          c.name AS customer_name,k.recipient_name,k.recipient_phone,k.address_text,k.created_at,
          COALESCE(e.full_name,u.username) AS created_by,d.cancelled_at,r.name AS cancel_reason,
          x.note AS cancel_note
        FROM delivery_orders d
        JOIN delivery_order_creations k ON k.company_id=d.company_id AND k.delivery_order_id=d.id
        JOIN warehouses w ON w.company_id=d.company_id AND w.id=d.source_warehouse_id
        JOIN sales_orders s ON s.company_id=d.company_id AND s.id=d.sales_order_id
        JOIN sales_invoices i ON i.company_id=k.company_id AND i.id=k.sales_invoice_id
        LEFT JOIN customers c ON c.company_id=d.company_id AND c.id=d.customer_id
        JOIN users u ON u.company_id=k.company_id AND u.id=k.actor_id
        LEFT JOIN employees e ON e.company_id=u.company_id AND e.id=u.employee_id
        LEFT JOIN delivery_order_cancellations x ON x.company_id=d.company_id AND x.delivery_order_id=d.id
        LEFT JOIN reason_codes r ON r.company_id=x.company_id AND r.id=x.reason_code_id
        WHERE d.company_id=${actor.companyId} AND d.id=${id}::uuid
        ${lock ? sql`FOR SHARE OF d` : sql``}`.execute(trx)
    ).rows[0];
    if (!d) throw new AppError(404, 'NOT_FOUND', 'Surat jalan tidak ditemukan.');
    if (!this.inScope(scopes, actor, d.branch_id, [d.source_warehouse_id]))
      throw new AppError(404, 'NOT_FOUND', 'Surat jalan tidak ditemukan.');
    const items = (
      await sql<{
        line_no: number;
        id: string;
        sku: string;
        name: string;
        unit: string;
        planned_qty_base: string;
        dispatched_qty_base: string;
        delivered_qty_base: string;
        returned_qty_base: string;
      }>`SELECT x.id,x.line_no,k.sku,p.name,u.name AS unit,x.planned_qty_base::text,
          x.dispatched_qty_base::text,x.delivered_qty_base::text,x.returned_qty_base::text
        FROM delivery_order_items x
        JOIN product_skus k ON k.company_id=x.company_id AND k.id=x.sku_id
        JOIN products p ON p.company_id=k.company_id AND p.id=k.product_id
        JOIN units u ON u.company_id=k.company_id AND u.id=k.base_unit_id
        WHERE x.company_id=${actor.companyId} AND x.delivery_order_id=${id}::uuid
        ORDER BY x.line_no`.execute(trx)
    ).rows;
    return { d, items };
  }

  /**
   * The surat jalan document (workflow 03-E §13): recipient and address as snapshotted at
   * creation, the sale and invoice it comes from, and the lines with names and units. Unlike the
   * metadata read (DLV-01/03) this carries recipient contact data, so it needs both the read
   * permission and the branch + source-warehouse scope of the delivery order.
   */
  async document(actor: ActorContext, rawId: string) {
    const id = uuid.parse(rawId);
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .setAccessMode('read only')
      .execute(async (trx) => {
        const scopes = await this.permit(trx, actor, 'delivery.order.read');
        const { d, items } = await this.loadDocument(trx, actor, scopes, id);
        // Reasons are offered only while the order can still be cancelled (and to those allowed).
        const cancelReasons =
          d.status === 'WAITING' &&
          (await this.access.hasPermission(actor, 'delivery.order.update', trx))
            ? (
                await sql<{
                  id: string;
                  name: string;
                  requires_note: boolean;
                }>`SELECT id,name,requires_note FROM reason_codes WHERE company_id=${actor.companyId}
                  AND module='delivery.cancel' AND active AND deleted_at IS NULL ORDER BY name,id`.execute(
                  trx,
                )
              ).rows
            : [];
        // DLV-05/07: the active driver, the dispatch time, and (for those allowed to assign while
        // the surat jalan has not left) the active employees of its branch to choose from.
        const assignment =
          (
            await sql<{
              driver_employee_id: string;
              driver_name: string;
              vehicle_reference: string | null;
            }>`SELECT a.driver_employee_id,e.full_name AS driver_name,a.vehicle_reference
              FROM delivery_assignments a JOIN employees e ON e.company_id=a.company_id AND e.id=a.driver_employee_id
              WHERE a.company_id=${actor.companyId} AND a.delivery_order_id=${id}::uuid
                AND a.unassigned_at IS NULL`.execute(trx)
          ).rows[0] ?? null;
        const dispatchedAt =
          (
            await sql<{ dispatched_at: Date }>`SELECT dispatched_at FROM delivery_order_dispatches
              WHERE company_id=${actor.companyId} AND delivery_order_id=${id}::uuid`.execute(trx)
          ).rows[0]?.dispatched_at ?? null;
        // DLV-09: the proof of delivery once completed (the photo is served by its own route).
        const pod =
          (
            await sql<{
              recipient_name: string;
              received_at: Date;
              notes: string | null;
              result_status: string;
            }>`SELECT p.recipient_name,p.received_at,p.notes,k.result_status
              FROM delivery_order_completions k
              JOIN proof_of_delivery p ON p.company_id=k.company_id AND p.id=k.proof_of_delivery_id
              WHERE k.company_id=${actor.companyId} AND k.delivery_order_id=${id}::uuid`.execute(
              trx,
            )
          ).rows[0] ?? null;
        // DLV-08/10/11: why the trip failed, when the rest came back, when it was closed; and the
        // failure reasons for those allowed to record one while the surat jalan is on the road.
        const failure =
          (
            await sql<{
              reason: string;
              note: string | null;
              failed_at: Date;
            }>`SELECT r.name AS reason,
                f.note,f.failed_at FROM delivery_order_failures f
              JOIN reason_codes r ON r.company_id=f.company_id AND r.id=f.reason_code_id
              WHERE f.company_id=${actor.companyId} AND f.delivery_order_id=${id}::uuid`.execute(
              trx,
            )
          ).rows[0] ?? null;
        const returnedAt =
          (
            await sql<{ returned_at: Date }>`SELECT returned_at FROM delivery_order_returns
              WHERE company_id=${actor.companyId} AND delivery_order_id=${id}::uuid`.execute(trx)
          ).rows[0]?.returned_at ?? null;
        const closedAt =
          (
            await sql<{ closed_at: Date }>`SELECT closed_at FROM delivery_order_closures
              WHERE company_id=${actor.companyId} AND delivery_order_id=${id}::uuid`.execute(trx)
          ).rows[0]?.closed_at ?? null;
        const failReasons =
          d.status === 'OUT_FOR_DELIVERY' &&
          (await this.access.hasPermission(actor, 'delivery.attempt.create', trx))
            ? (
                await sql<{
                  id: string;
                  name: string;
                  requires_note: boolean;
                }>`SELECT id,name,requires_note FROM reason_codes WHERE company_id=${actor.companyId}
                  AND module='delivery.fail' AND active AND deleted_at IS NULL ORDER BY name,id`.execute(
                  trx,
                )
              ).rows
            : [];
        const drivers =
          ['WAITING', 'PREPARING', 'READY'].includes(d.status) &&
          (await this.access.hasPermission(actor, 'delivery.assign', trx))
            ? (
                await sql<{ id: string; name: string }>`SELECT id,full_name AS name FROM employees
                  WHERE company_id=${actor.companyId} AND active AND deleted_at IS NULL
                    AND (branch_id IS NULL OR branch_id=${d.branch_id}) ORDER BY full_name,id`.execute(
                  trx,
                )
              ).rows
            : [];
        const { branch_id: _b, source_warehouse_id: _w, ...rest } = d;
        return json({
          ...rest,
          created_at: d.created_at.toISOString(),
          cancelled_at: d.cancelled_at ? d.cancelled_at.toISOString() : null,
          items,
          cancel_reasons: cancelReasons,
          assignment,
          dispatched_at: dispatchedAt ? dispatchedAt.toISOString() : null,
          drivers,
          proof_of_delivery: pod
            ? {
                recipient_name: pod.recipient_name,
                received_at: pod.received_at.toISOString(),
                notes: pod.notes,
                result_status: pod.result_status,
              }
            : null,
          failure: failure
            ? {
                reason: failure.reason,
                note: failure.note,
                failed_at: failure.failed_at.toISOString(),
              }
            : null,
          returned_at: returnedAt ? returnedAt.toISOString() : null,
          closed_at: closedAt ? closedAt.toISOString() : null,
          fail_reasons: failReasons,
        });
      });
  }

  async cancel(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const id = uuid.parse(rawId),
      input = deliveryCancelInput.parse(raw);
    return this.transaction(async (trx) => {
      const scopes = await this.permit(trx, actor, 'delivery.order.update');
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'delivery.order.cancel',
        key,
        requestHash: this.idempotency.requestHash({
          id,
          input,
          actor: actor.userId,
          session: actor.sessionId,
          epoch: actor.securityEpoch,
        }),
      });
      if (claim.replay) {
        if (claim.resourceId !== id)
          throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Kunci terikat pada surat jalan lain.');
        return claim.responseJson;
      }
      const order = (
        await sql<{
          id: string;
          document_no: string;
          status: string;
          version_no: number;
          branch_id: string;
          source_warehouse_id: string;
        }>`SELECT id,document_no,status,version_no,branch_id,source_warehouse_id FROM delivery_orders
          WHERE company_id=${actor.companyId} AND id=${id}::uuid FOR UPDATE`.execute(trx)
      ).rows[0];
      if (!order) throw new AppError(404, 'NOT_FOUND', 'Surat jalan tidak ditemukan.');
      if (!this.inScope(scopes, actor, order.branch_id, [order.source_warehouse_id]))
        throw new AppError(403, 'SCOPE_FORBIDDEN', 'Surat jalan ini di luar akses akun Anda.');
      if (order.version_no !== input.expected_version)
        throw new AppError(409, 'VERSION_CONFLICT', 'Versi surat jalan berubah; muat ulang.');
      if (order.status !== 'WAITING')
        throw conflict(
          'Hanya surat jalan yang belum disiapkan atau berangkat yang bisa dibatalkan.',
        );
      const reason = (
        await sql<{ requires_note: boolean }>`SELECT requires_note FROM reason_codes
          WHERE company_id=${actor.companyId} AND id=${input.reason_code_id}::uuid
            AND module='delivery.cancel' AND active AND deleted_at IS NULL`.execute(trx)
      ).rows[0];
      if (!reason)
        throw AppError.validation(
          'reason_code_id',
          'REASON_INVALID',
          'Pilih alasan pembatalan surat jalan yang tersedia.',
        );
      if (reason.requires_note && !input.note)
        throw AppError.validation('note', 'NOTE_REQUIRED', 'Alasan ini memerlukan catatan.');
      const at = (
        await sql<{ at: Date }>`SELECT clock_timestamp() AS "at"`.execute(trx)
      ).rows[0]!.at.toISOString();
      const after = order.version_no + 1;
      await sql`INSERT INTO delivery_order_cancellations(id,company_id,delivery_order_id,
          order_version_before,order_version_after,reason_code_id,note,actor_id,actor_session_id,cancelled_at)
        VALUES(${randomUUID()},${actor.companyId},${id}::uuid,${order.version_no},${after},
          ${input.reason_code_id}::uuid,${input.note ?? null},${actor.userId},${actor.sessionId},
          ${at}::timestamptz)`.execute(trx);
      await sql`UPDATE delivery_orders SET status='CANCELLED',version_no=${after},updated_at=now(),
          updated_by=${actor.userId},cancelled_at=${at}::timestamptz,cancelled_by=${actor.userId},
          cancel_reason_code_id=${input.reason_code_id}::uuid
        WHERE company_id=${actor.companyId} AND id=${id}::uuid AND version_no=${order.version_no}`.execute(
        trx,
      );
      const receipt = {
        id,
        document_no: order.document_no,
        status: 'CANCELLED' as const,
        version_no: after,
        cancelled_at: at,
      };
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'delivery.order.cancelled',
        entityType: 'delivery_order',
        entityId: id,
        requestId: actor.requestId,
        before: { status: order.status, version_no: order.version_no },
        after: record({
          ...receipt,
          reason_code_id: input.reason_code_id,
          note: input.note ?? null,
        }),
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'delivery_order',
        aggregateId: id,
        eventType: 'delivery.order.cancelled',
        requestId: actor.requestId,
        payload: record(receipt),
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: json(receipt),
        resourceType: 'delivery_order',
        resourceId: id,
      });
      return json(receipt);
    });
  }

  /**
   * DLV-02c: print or reprint the surat jalan (workflow 03-E §13; DLV-BR-14). Content comes from
   * the delivery order and its creation snapshot on the server. Every print is recorded with its
   * copy number, user and time; copy 2+ is marked as a reprint. Nothing else changes.
   */
  async print(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const id = uuid.parse(rawId),
      input = deliveryPrintInput.parse(raw ?? {});
    z.string().min(1).max(128).parse(key);
    return this.transaction(async (trx) => {
      const scopes = await this.permit(trx, actor, 'delivery.order.print');
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'delivery.order.print',
        key,
        requestHash: this.idempotency.requestHash({ id, input, actor: actor.userId }),
      });
      if (claim.replay) {
        const stored = claim.responseJson as { print_id?: string } | null;
        if (!stored || claim.resourceId !== stored.print_id)
          throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Kunci terikat pada cetakan lain.');
        return claim.responseJson;
      }
      const { d, items } = await this.loadDocument(trx, actor, scopes, id, true);
      if (d.status === 'CANCELLED')
        throw conflict('Surat jalan yang dibatalkan tidak bisa dicetak.');
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`print:DELIVERY_ORDER:${id}`},0))`.execute(
        trx,
      );
      const store = (
        await sql<{
          company_name: string;
          branch_name: string;
          address_json: unknown;
          phone: string | null;
        }>`SELECT co.name AS company_name,b.name AS branch_name,b.address_json,b.phone
          FROM branches b JOIN companies co ON co.id=b.company_id
          WHERE b.company_id=${actor.companyId} AND b.id=${d.branch_id}`.execute(trx)
      ).rows[0]!;
      const copy =
        (
          await sql<{
            n: number;
          }>`SELECT COALESCE(max(copy_no),0)::int AS n FROM delivery_order_prints
            WHERE company_id=${actor.companyId} AND delivery_order_id=${id}::uuid`.execute(trx)
        ).rows[0]!.n + 1;
      const printId = randomUUID();
      const printed = (
        await sql<{ printed_at: Date; printed_by: string }>`WITH inserted AS (
            INSERT INTO delivery_order_prints(id,company_id,branch_id,delivery_order_id,document_no,
              copy_no,layout,reason,printed_by)
            VALUES(${printId},${actor.companyId},${d.branch_id},${id}::uuid,${d.document_no},${copy},
              ${input.layout},${input.reason},${actor.userId})
            RETURNING printed_at,printed_by)
          SELECT inserted.printed_at,COALESCE(e.full_name,u.username) AS printed_by FROM inserted
          JOIN users u ON u.company_id=${actor.companyId} AND u.id=inserted.printed_by
          LEFT JOIN employees e ON e.company_id=u.company_id AND e.id=u.employee_id`.execute(trx)
      ).rows[0]!;
      const result = json({
        print_id: printId,
        copy_no: copy,
        reprint: copy > 1,
        layout: input.layout,
        printed_at: printed.printed_at.toISOString(),
        printed_by: printed.printed_by,
        store: {
          company_name: store.company_name,
          branch_name: store.branch_name,
          address_lines: addressLines(store.address_json),
          phone: store.phone,
        },
        delivery: {
          id: d.id,
          document_no: d.document_no,
          status: d.status,
          scheduled_date: d.scheduled_date,
          warehouse_name: d.warehouse_name,
          notes: d.notes,
          sales_document_no: d.sales_document_no,
          invoice_no: d.invoice_no,
          customer_name: d.customer_name,
          recipient_name: d.recipient_name,
          recipient_phone: d.recipient_phone,
          address_text: d.address_text,
          created_by: d.created_by,
        },
        items: items.map((i) => ({
          line_no: i.line_no,
          sku: i.sku,
          name: i.name,
          unit: i.unit,
          qty: i.planned_qty_base.includes('.')
            ? i.planned_qty_base.replace(/\.?0+$/u, '')
            : i.planned_qty_base,
        })),
      });
      const after = {
        print_id: printId,
        document_no: d.document_no,
        copy_no: copy,
        layout: input.layout,
        reason: input.reason,
      };
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: copy > 1 ? 'delivery.order.reprinted' : 'delivery.order.printed',
        entityType: 'delivery_order',
        entityId: id,
        requestId: actor.requestId,
        before: null,
        after: record(after),
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'delivery_order',
        aggregateId: id,
        eventType: 'document.printed',
        requestId: actor.requestId,
        payload: record({ print_id: printId, document_type: 'DELIVERY_ORDER', copy_no: copy }),
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: result,
        resourceType: 'delivery_order_print',
        resourceId: printId,
      });
      return result;
    });
  }
}
