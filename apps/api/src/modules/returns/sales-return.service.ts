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
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { DocumentNumberService } from '../purchasing/document-number.service.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';

// RET-01/02/03 (Owner decisions 2026-11-26; BR-10.01..10.03, BR-10.06; Lock API RET-01/RET-02;
// workflow 03-F §6-§9). A customer return is requested from a posted invoice: per line, at most
// what reached the customer minus earlier live returns, only for returnable products (RET-02),
// within 7 calendar days of the goods reaching the customer (RET-01: invoice date for pickup, the
// latest proof-of-delivery date of that line for delivery). The value comes from the invoice line
// (BR-10.06). Every return waits for the Pemeriksa (RET-03, F0-B); the request moves no stock and
// no money (BR-10.01).

type Trx = Transaction<DatabaseSchema>;
export const SALES_RETURN_SUBJECT = 'sales.return';
export const SALES_RETURN_ACTION = 'return.sales.create';
export const SALES_RETURN_READ = 'return.sales.read';
export const SALES_RETURN_REASON_MODULE = 'return.sales';
export const SALES_RETURN_WINDOW_DAYS = 7;
export const salesReturnNumberTemplate = 'RTJ/{BR}/{PERIOD}/{SEQ:4}';

const uuid = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu,
    'ID tidak valid',
  );
const qty = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,13})(?:\.\d{1,4})?$/u, 'Jumlah tidak valid')
  .refine((v) => Number(v) > 0, 'Jumlah harus lebih dari 0');
export const salesReturnCreateInput = z
  .object({
    sales_invoice_id: uuid,
    notes: z
      .string()
      .transform((v) => v.normalize('NFC').trim())
      .pipe(z.string().min(1).max(500))
      .nullish()
      .transform((v) => v ?? null),
    // PICKUP-01: the store picks the goods up; the zone's fee is fixed on the request.
    pickup_zone_id: uuid.nullish(),
    items: z
      .array(z.object({ sales_invoice_item_id: uuid, qty, reason_code_id: uuid }).strict())
      .min(1)
      .max(100)
      .refine(
        (items) => new Set(items.map((i) => i.sales_invoice_item_id)).size === items.length,
        'Setiap baris faktur hanya boleh sekali',
      ),
  })
  .strict();
export const salesReturnEligibilityQuery = z
  .object({ invoice_no: z.string().trim().min(1).max(64) })
  .strict();

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;
const record = (value: object) => JSON.parse(JSON.stringify(value)) as Record<string, JsonValue>;
const rupiah = (value: string) =>
  'Rp ' + new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 }).format(Number(value));
const trimQty = (v: string) => (v.includes('.') ? v.replace(/\.?0+$/u, '') : v);
const conflict = (message: string) => new AppError(409, 'STATE_CONFLICT', message);
const rule = (field: string, code: string, message: string) =>
  AppError.validation(field, code, message);

type InvoiceHead = {
  id: string;
  branch_id: string;
  document_no: string;
  status: string;
  invoice_date: string;
  sales_order_id: string;
  customer_id: string | null;
  customer_name: string | null;
  fulfillment_type: string;
  order_status: string;
  today: string;
};
type LineFacts = {
  id: string;
  line_no: number;
  description: string;
  qty_base: string;
  line_total: string;
  sales_order_item_id: string;
  sku_id: string;
  unit: string;
  returnable: boolean;
  received_qty: string;
  received_on: string | null;
  live_qty: string;
  live_value: string;
};
export type SalesReturnRow = {
  id: string;
  company_id: string;
  branch_id: string;
  document_no: string;
  status: string;
  version_no: number;
  created_by: string;
  sales_invoice_id: string;
  sales_order_id: string;
  customer_id: string | null;
  requested_at: Date;
  approval_request_id: string | null;
  notes: string | null;
  return_value: string;
  window_start: string;
  approved_at: Date | null;
  approved_by: string | null;
  ended_at: Date | null;
  snapshot_json: JsonValue;
  snapshot_hash: string;
  approval_status: string | null;
  pickup_zone_id: string | null;
  pickup_fee: string;
};

/** Jakarta calendar day arithmetic on YYYY-MM-DD strings. */
const addDays = (day: string, days: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** RET-01: open through the 7th calendar day after the goods reached the customer (Jakarta). */
export function returnWindow(today: string, receivedOn: string | null) {
  if (!receivedOn) return { lastDay: null, open: false };
  const lastDay = addDays(receivedOn, SALES_RETURN_WINDOW_DAYS);
  return { lastDay, open: today <= lastDay };
}

@Injectable()
export class SalesReturnService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
    @Inject(AuditService) readonly audit: AuditService,
    @Inject(OutboxService) readonly outbox: OutboxService,
    @Inject(IdempotencyService) readonly idempotency: IdempotencyService,
    @Inject(ApprovalRequestService) readonly requests: ApprovalRequestService,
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
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Faktur sedang diproses bersamaan; muat ulang lalu coba lagi.',
            true,
          );
        throw error;
      }
    }
  }

  private async requirePermission(actor: ActorContext, trx: Trx, codes: string[]) {
    for (const code of codes) if (await this.access.hasPermission(actor, code, trx)) return;
    throw new AppError(403, 'FORBIDDEN', 'Izin retur penjualan diperlukan.');
  }

  private async inScope(actor: ActorContext, trx: Trx, branchId: string) {
    return this.access.isContextAllowed(
      await this.access.scopes(actor, trx),
      actor.companyId,
      branchId,
    );
  }

  private async invoice(
    trx: Trx,
    companyId: string,
    where: { id: string } | { no: string },
    lock = false,
  ): Promise<InvoiceHead | undefined> {
    return (
      await sql<InvoiceHead>`SELECT i.id,i.branch_id,i.document_no,i.status,i.invoice_date::text,
          i.sales_order_id,i.customer_id,c.name AS customer_name,s.fulfillment_type,s.status AS order_status,
          (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')::date::text AS today
        FROM sales_invoices i
        JOIN sales_orders s ON s.company_id=i.company_id AND s.id=i.sales_order_id
        LEFT JOIN customers c ON c.company_id=i.company_id AND c.id=i.customer_id
        WHERE i.company_id=${companyId}
          AND ${'id' in where ? sql`i.id=${where.id}::uuid` : sql`upper(i.document_no)=upper(${where.no})`}
        ORDER BY i.id LIMIT 1 ${lock ? sql`FOR UPDATE OF i` : sql``}`.execute(trx)
    ).rows[0];
  }

  /** Per invoice line: what reached the customer, when, and what live returns already took. */
  private async lines(trx: Trx, companyId: string, head: InvoiceHead): Promise<LineFacts[]> {
    const delivery = head.fulfillment_type === 'DELIVERY';
    return (
      await sql<LineFacts>`SELECT ii.id,ii.line_no,ii.description,ii.qty_base::text,ii.line_total::text,
          ii.sales_order_item_id,oi.sku_id,u.name AS unit,p.returnable,
          ${
            delivery
              ? sql`(SELECT coalesce(sum(d.delivered_qty_base),0) FROM delivery_order_items d
                  JOIN delivery_orders o ON o.company_id=d.company_id AND o.id=d.delivery_order_id
                  WHERE d.company_id=ii.company_id AND d.sales_order_item_id=ii.sales_order_item_id
                    AND o.status<>'CANCELLED')::text`
              : sql`ii.qty_base::text`
          } AS received_qty,
          ${
            delivery
              ? sql`(SELECT max((c.completed_at AT TIME ZONE 'Asia/Jakarta')::date)::text
                  FROM delivery_order_completion_items ci
                  JOIN delivery_order_completions c ON c.company_id=ci.company_id AND c.id=ci.delivery_order_completion_id
                  JOIN delivery_order_items d ON d.company_id=ci.company_id AND d.id=ci.delivery_order_item_id
                  WHERE ci.company_id=ii.company_id AND d.sales_order_item_id=ii.sales_order_item_id
                    AND ci.delivered_qty_base>0)`
              : sql`${head.invoice_date}::text`
          } AS received_on,
          coalesce(live.qty,0)::text AS live_qty,coalesce(live.value,0)::text AS live_value
        FROM sales_invoice_items ii
        JOIN sales_order_items oi ON oi.company_id=ii.company_id AND oi.id=ii.sales_order_item_id
        JOIN product_skus k ON k.company_id=oi.company_id AND k.id=oi.sku_id
        JOIN products p ON p.company_id=k.company_id AND p.id=k.product_id
        JOIN units u ON u.company_id=k.company_id AND u.id=k.base_unit_id
        LEFT JOIN LATERAL (SELECT sum(y.requested_qty_base) qty,sum(y.return_value) value
          FROM sales_return_items y JOIN sales_returns r ON r.company_id=y.company_id AND r.id=y.sales_return_id
          LEFT JOIN approval_requests a ON a.company_id=r.company_id AND a.id=r.approval_request_id
          WHERE y.company_id=ii.company_id AND y.sales_invoice_item_id=ii.id
            AND sales_return_is_live(r.status,a.status)) live ON true
        WHERE ii.company_id=${companyId} AND ii.sales_invoice_id=${head.id}::uuid
        ORDER BY ii.line_no`.execute(trx)
    ).rows;
  }

  /** Why a line cannot be returned now, or null; and how much can still be returned. */
  private lineState(head: InvoiceHead, l: LineFacts) {
    const left = scaled(l.received_qty, 4) - scaled(l.live_qty, 4);
    const { lastDay, open } = returnWindow(head.today, l.received_on);
    const blocked = !l.returnable
      ? 'Produk ini tidak bisa diretur.'
      : !l.received_on || scaled(l.received_qty, 4) === 0n
        ? 'Barang belum sampai ke pelanggan.'
        : !open
          ? `Batas retur 7 hari sudah lewat (terakhir ${lastDay}).`
          : left <= 0n
            ? 'Semua jumlah baris ini sudah diretur.'
            : null;
    return { left: left > 0n ? left : 0n, lastDay, blocked };
  }

  private openInvoiceProblem(head: InvoiceHead) {
    if (!['POSTED', 'LOCKED'].includes(head.status) || head.order_status !== 'POSTED')
      return 'Faktur ini sudah dibatalkan; retur tidak bisa dibuat.';
    return null;
  }

  /** RET-02 preparation: the invoice lines the counter may return now (by invoice number). */
  async eligibility(actor: ActorContext, raw: unknown) {
    const query = salesReturnEligibilityQuery.parse(raw);
    return this.transaction(async (trx) => {
      await this.requirePermission(actor, trx, [SALES_RETURN_ACTION]);
      const head = await this.invoice(trx, actor.companyId, { no: query.invoice_no });
      if (!head || !(await this.inScope(actor, trx, head.branch_id)))
        throw new AppError(404, 'NOT_FOUND', 'Faktur tidak ditemukan.');
      const lines = await this.lines(trx, actor.companyId, head);
      const reasons = (
        await sql<{ id: string; name: string; requires_note: boolean }>`SELECT id,name,requires_note
          FROM reason_codes WHERE company_id=${actor.companyId} AND module=${SALES_RETURN_REASON_MODULE}
            AND active AND deleted_at IS NULL ORDER BY name,id`.execute(trx)
      ).rows;
      const problem = this.openInvoiceProblem(head);
      return json({
        invoice: {
          id: head.id,
          document_no: head.document_no,
          invoice_date: head.invoice_date,
          customer_name: head.customer_name,
          fulfillment_type: head.fulfillment_type,
        },
        problem,
        today: head.today,
        lines: lines.map((l) => {
          const s = this.lineState(head, l);
          return {
            sales_invoice_item_id: l.id,
            line_no: l.line_no,
            description: l.description,
            unit: l.unit,
            invoice_qty: l.qty_base,
            received_qty: l.received_qty,
            returned_qty: l.live_qty,
            returnable_qty: formatted(problem || s.blocked ? 0n : s.left, 4),
            line_total: l.line_total,
            last_day: s.lastDay,
            blocked_reason: problem ?? s.blocked,
          };
        }),
        reasons,
      });
    });
  }

  /** Line value from the invoice (BR-10.06): proportional, and exactly the rest on the last part. */
  private value(l: LineFacts, q: bigint) {
    const lineQty = scaled(l.qty_base, 4),
      total = scaled(l.line_total, 2),
      liveQty = scaled(l.live_qty, 4),
      liveValue = scaled(l.live_value, 2);
    if (liveQty + q === lineQty) return total - liveValue;
    return (total * q * 2n + lineQty) / (2n * lineQty);
  }

  private payload(
    head: InvoiceHead,
    items: { line: LineFacts; qty: string; value: string; reason: string }[],
    total: string,
    windowStart: string,
    requestedBy: string,
    notes: string | null,
    pickup: { zone_id: string; fee: string } | null = null,
  ) {
    return {
      // PICKUP-01: only present for a pickup return, so other payloads are unchanged.
      ...(pickup ? { pickup_zone_id: pickup.zone_id, pickup_fee: pickup.fee } : {}),
      sales_invoice_id: head.id,
      invoice_open: !this.openInvoiceProblem(head),
      customer_id: head.customer_id,
      return_value: total,
      window_start: windowStart,
      requested_by: requestedBy,
      notes,
      items: items.map((i) => ({
        sales_invoice_item_id: i.line.id,
        qty: i.qty,
        return_value: i.value,
        reason_code_id: i.reason,
      })),
    };
  }

  /** RET-02: create the request and its approval for the Pemeriksa (RET-03). */
  async create(actor: ActorContext, key: string, raw: unknown) {
    const input = salesReturnCreateInput.parse(raw);
    z.string().min(1).max(128).parse(key);
    return this.transaction(async (trx) => {
      await this.requirePermission(actor, trx, [SALES_RETURN_ACTION]);
      const head = await this.invoice(trx, actor.companyId, { id: input.sales_invoice_id }, true);
      if (!head || !(await this.inScope(actor, trx, head.branch_id)))
        throw new AppError(404, 'NOT_FOUND', 'Faktur tidak ditemukan.');
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: SALES_RETURN_ACTION,
        key,
        requestHash: this.idempotency.requestHash({ input, actor: actor.userId }),
      });
      if (claim.replay) return claim.responseJson;
      const problem = this.openInvoiceProblem(head);
      if (problem) throw conflict(problem);
      await this.closeEnded(trx, actor, head.id);
      const facts = new Map((await this.lines(trx, actor.companyId, head)).map((l) => [l.id, l]));
      const reasonRows = (
        await sql<{ id: string; requires_note: boolean }>`SELECT id,requires_note FROM reason_codes
          WHERE company_id=${actor.companyId} AND module=${SALES_RETURN_REASON_MODULE} AND active
            AND deleted_at IS NULL AND id = ANY(${input.items.map((i) => i.reason_code_id)}::uuid[])
          FOR SHARE`.execute(trx)
      ).rows;
      const reasons = new Map(reasonRows.map((r) => [r.id, r]));
      const items = input.items.map((item, index) => {
        const line = facts.get(item.sales_invoice_item_id);
        const field = `items.${index}`;
        if (!line)
          throw rule(
            `${field}.sales_invoice_item_id`,
            'LINE_UNKNOWN',
            'Baris faktur tidak ditemukan.',
          );
        const reason = reasons.get(item.reason_code_id);
        if (!reason)
          throw rule(
            `${field}.reason_code_id`,
            'REASON_INVALID',
            'Pilih alasan retur yang tersedia.',
          );
        if (reason.requires_note && !input.notes)
          throw rule('notes', 'NOTE_REQUIRED', 'Alasan ini memerlukan catatan.');
        const state = this.lineState(head, line);
        if (state.blocked)
          throw rule(`${field}.qty`, 'NOT_RETURNABLE', `${line.description}: ${state.blocked}`);
        const q = scaled(item.qty, 4);
        if (q > state.left)
          throw rule(
            `${field}.qty`,
            'QTY_EXCEEDS',
            `${line.description}: paling banyak ${trimQty(formatted(state.left, 4))} ${line.unit}.`,
          );
        const value = this.value(line, q);
        if (value <= 0n)
          throw rule(
            `${field}.qty`,
            'VALUE_TOO_SMALL',
            `${line.description}: nilai retur terlalu kecil.`,
          );
        return {
          line,
          qty: formatted(q, 4),
          value: formatted(value, 2),
          reason: item.reason_code_id,
          start: line.received_on!,
        };
      });
      const total = formatted(
        items.reduce((s, i) => s + scaled(i.value, 2), 0n),
        2,
      );
      const windowStart = items.map((i) => i.start).sort()[0]!;
      const id = randomUUID();
      await this.ensureSequence(trx, actor, head.branch_id);
      const documentNo = await this.numbers.allocate(
        trx,
        actor,
        head.branch_id,
        'SALES_RETURN',
        id,
      );
      let pickup: { zone_id: string; fee: string } | null = null;
      if (input.pickup_zone_id) {
        const zone = (
          await sql<{
            fee: string;
          }>`SELECT fee::text FROM delivery_zones WHERE company_id=${actor.companyId}
            AND id=${input.pickup_zone_id}::uuid AND active`.execute(trx)
        ).rows[0];
        if (!zone)
          throw AppError.validation(
            'pickup_zone_id',
            'ZONE_UNKNOWN',
            'Zona jemput tidak ditemukan.',
          );
        if (scaled(zone.fee, 2) >= scaled(total, 2))
          throw rule(
            'pickup_zone_id',
            'PICKUP_FEE_TOO_HIGH',
            'Ongkir jemput tidak boleh sama atau lebih besar dari nilai retur.',
          );
        pickup = { zone_id: input.pickup_zone_id, fee: zone.fee };
      }
      const payload = this.payload(
        head,
        items,
        total,
        windowStart,
        actor.userId,
        input.notes,
        pickup,
      );
      const hash = this.idempotency.requestHash(payload);
      await sql`INSERT INTO sales_returns(id,company_id,branch_id,document_no,status,created_by,updated_by,
          sales_invoice_id,sales_order_id,customer_id,requested_at,return_type,notes,return_value,window_start,
          snapshot_json,snapshot_hash,pickup_zone_id,pickup_fee)
        VALUES(${id},${actor.companyId},${head.branch_id}::uuid,${documentNo},'REQUESTED',${actor.userId},
          ${actor.userId},${head.id}::uuid,${head.sales_order_id}::uuid,${head.customer_id},clock_timestamp(),
          'SALES_RETURN',${input.notes},${total}::numeric,${windowStart}::date,${JSON.stringify(payload)}::jsonb,
          ${hash},${pickup?.zone_id ?? null}::uuid,${pickup?.fee ?? '0'}::numeric)`.execute(trx);
      for (const [index, item] of items.entries())
        await sql`INSERT INTO sales_return_items(id,company_id,sales_return_id,line_no,sales_invoice_item_id,
            sales_order_item_id,sku_id,requested_qty_base,return_value,reason_code_id)
          VALUES(${randomUUID()},${actor.companyId},${id}::uuid,${index + 1},${item.line.id}::uuid,
            ${item.line.sales_order_item_id}::uuid,${item.line.sku_id}::uuid,${item.qty}::numeric,
            ${item.value}::numeric,${item.reason}::uuid)`.execute(trx);
      const approval = await this.requests.createWithinTransaction(
        trx,
        actor,
        `sales-return:${id}`,
        {
          subjectType: SALES_RETURN_SUBJECT,
          subjectId: id,
          actionCode: SALES_RETURN_ACTION,
          proposedPayload: payload,
          payloadSchemaVersion: 1,
          expectedSubjectVersion: 1,
        },
      );
      await sql`UPDATE sales_returns SET approval_request_id=${approval.id}::uuid
        WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(trx);
      const result = {
        id,
        document_no: documentNo,
        status: 'REQUESTED' as const,
        version_no: 1,
        sales_invoice_id: head.id,
        invoice_no: head.document_no,
        return_value: total,
        approval: { id: approval.id, document_no: approval.document_no, status: approval.status },
      };
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'sales.return.requested',
        entityType: 'sales_return',
        entityId: id,
        requestId: actor.requestId,
        branchId: head.branch_id,
        after: json({ ...result, snapshot_hash: hash }),
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'sales_return',
        aggregateId: id,
        eventType: 'sales.return.requested',
        requestId: actor.requestId,
        payload: record(result),
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: json(result),
        resourceType: 'sales_return',
        resourceId: id,
      });
      return json(result);
    });
  }

  /**
   * RET-07 (Owner 2026-12-04): an approved return whose goods the customer did not bring (all of
   * them) is cancelled. Nothing was received, so no stock or money moves; the quantity is free
   * for a new request. Same permission as making the request.
   */
  async cancel(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const id = z.string().uuid().parse(rawId);
    const input = z
      .object({
        expected_version: z.number().int().positive().max(2147483646),
        note: z
          .string()
          .transform((v) => v.normalize('NFC').trim())
          .pipe(z.string().min(1).max(500)),
      })
      .strict()
      .parse(raw);
    z.string().min(1).max(128).parse(key);
    return this.transaction(async (trx) => {
      if (!(await this.access.hasPermission(actor, SALES_RETURN_ACTION, trx)))
        throw new AppError(403, 'FORBIDDEN', 'Izin retur penjualan diperlukan.');
      const found = await this.row(trx, actor.companyId, id).catch(() => null);
      if (
        !found ||
        !this.access.isContextAllowed(
          await this.access.scopes(actor, trx),
          actor.companyId,
          found.branch_id,
        )
      )
        throw new AppError(404, 'NOT_FOUND', 'Retur penjualan tidak ditemukan.');
      await this.lock(trx, actor.companyId, id);
      const row = await this.row(trx, actor.companyId, id);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'return.sales.cancel',
        key,
        requestHash: this.idempotency.requestHash({ id, input, actor: actor.userId }),
      });
      if (claim.replay) return claim.responseJson;
      if (row.version_no !== input.expected_version)
        throw new AppError(409, 'VERSION_CONFLICT', 'Retur sudah berubah; muat ulang.');
      if (row.status !== 'APPROVED')
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Hanya retur yang sudah disetujui dan barangnya belum diterima yang bisa dibatalkan.',
        );
      await sql`UPDATE sales_returns SET status='CANCELLED',version_no=version_no+1,
          ended_at=clock_timestamp(),updated_at=now(),updated_by=${actor.userId}
        WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(trx);
      const result = {
        id,
        document_no: row.document_no,
        status: 'CANCELLED' as const,
        version_no: row.version_no + 1,
      };
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'sales.return.cancelled',
        entityType: 'sales_return',
        entityId: id,
        requestId: actor.requestId,
        branchId: row.branch_id,
        before: { status: row.status, version_no: row.version_no },
        after: { ...result, note: input.note },
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'sales_return',
        aggregateId: id,
        eventType: 'sales.return.cancelled',
        requestId: actor.requestId,
        payload: { ...result, note: input.note },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: json(result),
        resourceType: 'sales_return',
        resourceId: id,
      });
      return json(result);
    });
  }

  /** Requests of this invoice whose approval ended are closed, so their quantity is free again. */
  private async closeEnded(trx: Trx, actor: ActorContext, invoiceId: string) {
    await sql`UPDATE sales_returns r SET status=CASE WHEN a.status='REJECTED' THEN 'REJECTED' ELSE 'CANCELLED' END,
        version_no=r.version_no+1,ended_at=clock_timestamp(),updated_at=now(),updated_by=${actor.userId}
      FROM approval_requests a
      WHERE r.company_id=${actor.companyId} AND r.sales_invoice_id=${invoiceId}::uuid AND r.status='REQUESTED'
        AND a.company_id=r.company_id AND a.id=r.approval_request_id
        AND a.status IN ('REJECTED','RETURNED','CANCELLED','EXPIRED')`.execute(trx);
  }

  /** Branch sequence RTJ/{BR}/{YYYYMM}/{0001}, created on first use like the surat jalan. */
  private async ensureSequence(trx: Trx, actor: ActorContext, branchId: string) {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`f4-number:${actor.companyId}:SALES_RETURN`},0))`.execute(
      trx,
    );
    const current = (
      await sql`SELECT id FROM document_sequences WHERE company_id=${actor.companyId}
        AND document_type='SALES_RETURN' AND (branch_id=${branchId}::uuid OR branch_id IS NULL)
        AND active AND deleted_at IS NULL AND effective_from<=now()
        AND (effective_to IS NULL OR effective_to>now())`.execute(trx)
    ).rows;
    if (!current.length)
      await sql`INSERT INTO document_sequences(id,company_id,branch_id,document_type,prefix_template,
          period_pattern,reset_policy,last_value,effective_from,created_by)
        VALUES(${randomUUID()},${actor.companyId},${branchId}::uuid,'SALES_RETURN',
          ${salesReturnNumberTemplate},'YYYYMM','MONTHLY',0,now()-interval '1 millisecond',${actor.userId})`.execute(
        trx,
      );
  }

  // ---- F0-B adapter support -------------------------------------------------------------

  async row(trx: Trx, companyId: string, id: string, lock = false): Promise<SalesReturnRow> {
    const row = (
      await sql<SalesReturnRow>`SELECT r.id,r.company_id,r.branch_id,r.document_no,r.status,r.version_no,
          r.created_by,r.sales_invoice_id,r.sales_order_id,r.customer_id,r.requested_at,r.approval_request_id,
          r.notes,r.return_value::text,r.window_start::text,r.approved_at,r.approved_by,r.ended_at,
          r.snapshot_json,r.snapshot_hash,a.status AS approval_status,r.pickup_zone_id,r.pickup_fee::text
        FROM sales_returns r
        LEFT JOIN approval_requests a ON a.company_id=r.company_id AND a.id=r.approval_request_id
        WHERE r.company_id=${companyId} AND r.id=${uuid.parse(id)}::uuid
        ${lock ? sql`FOR UPDATE OF r` : sql``}`.execute(trx)
    ).rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Retur penjualan tidak ditemukan.');
    return row;
  }

  /** The approval payload recomputed from the database now; equal while nothing changed. */
  async canonical(trx: Trx, row: SalesReturnRow): Promise<JsonValue> {
    const head = await this.invoice(trx, row.company_id, { id: row.sales_invoice_id });
    if (!head) return json({ stale: true });
    const items = (
      await sql<{
        sales_invoice_item_id: string;
        qty: string;
        value: string;
        reason: string;
      }>`SELECT
          sales_invoice_item_id,requested_qty_base::text qty,return_value::text value,reason_code_id reason
        FROM sales_return_items WHERE company_id=${row.company_id} AND sales_return_id=${row.id}::uuid
        ORDER BY line_no`.execute(trx)
    ).rows;
    return json(
      this.payload(
        head,
        items.map((i) => ({
          line: { id: i.sales_invoice_item_id } as LineFacts,
          qty: i.qty,
          value: i.value,
          reason: i.reason,
        })),
        row.return_value,
        row.window_start,
        row.created_by,
        row.notes,
        row.pickup_zone_id ? { zone_id: row.pickup_zone_id, fee: row.pickup_fee } : null,
      ),
    );
  }

  /** Invoice first, then the return: the same order as a new request (no lock cycle). */
  async lock(trx: Trx, companyId: string, id: string) {
    const row = await this.row(trx, companyId, id);
    await sql`SELECT id FROM sales_invoices WHERE company_id=${companyId} AND id=${row.sales_invoice_id}::uuid
      FOR UPDATE`.execute(trx);
    await this.row(trx, companyId, id, true);
  }

  /** Activation by the approving Pemeriksa: the goods may now be received back. */
  async activate(trx: Trx, actor: ActorContext, id: string) {
    const row = await this.row(trx, actor.companyId, id, true);
    if (row.status !== 'REQUESTED') throw conflict('Pengajuan retur ini sudah selesai.');
    if (this.idempotency.requestHash(await this.canonical(trx, row)) !== row.snapshot_hash)
      throw conflict('Faktur berubah sejak retur diajukan; minta kasir mengajukan ulang.');
    const at = (await sql<{ at: Date }>`SELECT clock_timestamp() AS "at"`.execute(trx)).rows[0]!.at;
    await sql`UPDATE sales_returns SET status='APPROVED',version_no=version_no+1,approved_at=${at.toISOString()}::timestamptz,
        approved_by=${actor.userId},updated_at=now(),updated_by=${actor.userId}
      WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(trx);
    return {
      id,
      document_no: row.document_no,
      version_no: row.version_no + 1,
      status: 'APPROVED' as const,
      return_value: row.return_value,
      approved_at: at.toISOString(),
    };
  }

  private async describeLines(trx: Trx, companyId: string, id: string) {
    return (
      await sql<{
        id: string;
        line_no: number;
        description: string;
        unit: string;
        qty: string;
        value: string;
        reason: string;
        received_qty: string;
        condition_code: string;
        sales_invoice_item_id: string;
      }>`SELECT x.id,x.line_no,ii.description,u.name AS unit,x.requested_qty_base::text qty,x.return_value::text value,
          r.name reason,x.received_qty_base::text received_qty,x.condition_code,x.sales_invoice_item_id
        FROM sales_return_items x
        JOIN sales_invoice_items ii ON ii.company_id=x.company_id AND ii.id=x.sales_invoice_item_id
        JOIN product_skus k ON k.company_id=x.company_id AND k.id=x.sku_id
        JOIN units u ON u.company_id=k.company_id AND u.id=k.base_unit_id
        JOIN reason_codes r ON r.company_id=x.company_id AND r.id=x.reason_code_id
        WHERE x.company_id=${companyId} AND x.sales_return_id=${id}::uuid ORDER BY x.line_no`.execute(
        trx,
      )
    ).rows;
  }

  static statusOf(row: { status: string; approval_status: string | null }) {
    if (row.status === 'REQUESTED' && row.approval_status === 'REJECTED') return 'REJECTED';
    if (
      row.status === 'REQUESTED' &&
      ['RETURNED', 'CANCELLED', 'EXPIRED'].includes(row.approval_status ?? '')
    )
      return 'CANCELLED';
    return row.status;
  }

  /** Plain-language summary for the Pemeriksa (no raw ids), read from the database. */
  async describe(trx: Trx, row: SalesReturnRow): Promise<JsonValue> {
    const head = (
      await sql<{
        invoice_no: string;
        invoice_date: string;
        customer: string | null;
        requester: string;
      }>`SELECT
          i.document_no invoice_no,i.invoice_date::text invoice_date,c.name customer,
          COALESCE(e.full_name,u.username) requester
        FROM sales_returns r
        JOIN sales_invoices i ON i.company_id=r.company_id AND i.id=r.sales_invoice_id
        LEFT JOIN customers c ON c.company_id=r.company_id AND c.id=r.customer_id
        JOIN users u ON u.company_id=r.company_id AND u.id=r.created_by
        LEFT JOIN employees e ON e.company_id=u.company_id AND e.id=u.employee_id
        WHERE r.company_id=${row.company_id} AND r.id=${row.id}::uuid`.execute(trx)
    ).rows[0]!;
    const lines = await this.describeLines(trx, row.company_id, row.id);
    const status = SalesReturnService.statusOf(row);
    return json({
      retur: row.document_no,
      faktur: `${head.invoice_no} (${head.invoice_date})`,
      pelanggan: head.customer ?? 'Umum',
      diajukan_oleh: head.requester,
      barang: lines.map(
        (l) => `${l.description}: ${trimQty(l.qty)} ${l.unit}, ${rupiah(l.value)} (${l.reason})`,
      ),
      nilai_retur: rupiah(row.return_value),
      // PICKUP-01: the Pemeriksa decides whether the store picks the goods up.
      penyerahan_barang: row.pickup_zone_id
        ? `Dijemput toko; ongkir jemput ${rupiah(row.pickup_fee)} dipotong saat retur diselesaikan`
        : 'Pelanggan membawa ke toko',
      catatan: row.notes ?? '—',
      status_pengajuan:
        status === 'APPROVED'
          ? 'Disetujui, menunggu barang diterima di gudang'
          : status === 'REJECTED'
            ? 'Ditolak'
            : status === 'CANCELLED'
              ? 'Batal'
              : status === 'REQUESTED'
                ? 'Menunggu keputusan'
                : status,
      jika_disetujui: [
        'Barang boleh diterima kembali di gudang dan diperiksa kondisinya',
        'Belum ada uang keluar atau utang dipotong; itu langkah berikutnya',
        'Nilai retur diambil dari harga di faktur, bukan harga hari ini',
      ],
    });
  }

  // ---- Reads ------------------------------------------------------------------------------

  /** RET-01: recent returns in the actor's branches. */
  async list(actor: ActorContext) {
    return this.transaction(async (trx) => {
      await this.requirePermission(actor, trx, [SALES_RETURN_READ, SALES_RETURN_ACTION]);
      const scopes = await this.access.scopes(actor, trx);
      const rows = (
        await sql<{
          id: string;
          branch_id: string;
          document_no: string;
          status: string;
          approval_status: string | null;
          invoice_no: string;
          customer_name: string | null;
          return_value: string;
          requested_at: Date;
        }>`SELECT r.id,r.branch_id,r.document_no,r.status,a.status approval_status,i.document_no invoice_no,
            c.name customer_name,r.return_value::text,r.requested_at
          FROM sales_returns r
          JOIN sales_invoices i ON i.company_id=r.company_id AND i.id=r.sales_invoice_id
          LEFT JOIN customers c ON c.company_id=r.company_id AND c.id=r.customer_id
          LEFT JOIN approval_requests a ON a.company_id=r.company_id AND a.id=r.approval_request_id
          WHERE r.company_id=${actor.companyId}
          ORDER BY r.requested_at DESC,r.id LIMIT 200`.execute(trx)
      ).rows;
      return json({
        items: rows
          .filter((r) => this.access.isContextAllowed(scopes, actor.companyId, r.branch_id))
          .slice(0, 50)
          .map((r) => ({
            id: r.id,
            document_no: r.document_no,
            status: SalesReturnService.statusOf(r),
            invoice_no: r.invoice_no,
            customer_name: r.customer_name,
            return_value: r.return_value,
            requested_at: r.requested_at.toISOString(),
          })),
      });
    });
  }

  /** One return with its lines and approval. */
  async get(actor: ActorContext, rawId: string) {
    const id = uuid.parse(rawId);
    return this.transaction(async (trx) => {
      await this.requirePermission(actor, trx, [SALES_RETURN_READ, SALES_RETURN_ACTION]);
      const row = await this.row(trx, actor.companyId, id).catch(() => null);
      if (!row || !(await this.inScope(actor, trx, row.branch_id)))
        throw new AppError(404, 'NOT_FOUND', 'Retur penjualan tidak ditemukan.');
      const invoice = (
        await sql<{
          document_no: string;
          customer_name: string | null;
          approval_no: string | null;
        }>`SELECT
            i.document_no,c.name customer_name,a.document_no approval_no
          FROM sales_invoices i
          LEFT JOIN customers c ON c.company_id=i.company_id AND c.id=i.customer_id
          LEFT JOIN approval_requests a ON a.company_id=i.company_id AND a.id=${row.approval_request_id}::uuid
          WHERE i.company_id=${actor.companyId} AND i.id=${row.sales_invoice_id}::uuid`.execute(trx)
      ).rows[0]!;
      const lines = await this.describeLines(trx, actor.companyId, id);
      return json({
        id: row.id,
        document_no: row.document_no,
        status: SalesReturnService.statusOf(row),
        version_no: row.version_no,
        invoice_no: invoice.document_no,
        customer_name: invoice.customer_name,
        requested_at: row.requested_at.toISOString(),
        approved_at: row.approved_at?.toISOString() ?? null,
        return_value: row.return_value,
        // PICKUP-01: picked up by the store; the fee is taken off at settlement.
        pickup: row.pickup_zone_id,
        pickup_fee: row.pickup_fee,
        notes: row.notes,
        approval: row.approval_request_id
          ? {
              id: row.approval_request_id,
              document_no: invoice.approval_no,
              status: row.approval_status,
            }
          : null,
        items: lines.map((l) => ({
          id: l.id,
          line_no: l.line_no,
          description: l.description,
          unit: l.unit,
          qty: l.qty,
          return_value: l.value,
          reason: l.reason,
          received_qty: l.received_qty,
          condition_code: l.condition_code,
        })),
      });
    });
  }
}
