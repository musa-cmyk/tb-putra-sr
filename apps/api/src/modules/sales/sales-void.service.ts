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
import { InventoryPostingService } from '../inventory/inventory-posting.service.js';
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';
import { SalesDraftRuntime } from './sales-draft-runtime.js';
import { parseSalesPosContext, type SalesPosContext } from './sales-draft-authority.js';
import { authorizeSalesVoid } from './sales-confirm-authority.js';

// VOID-01 (Owner decisions 2026-11-22; Lock API SAL-09 POST /sales-orders/{orderId}/void,
// permission sales.order.void, POSTED -> VOID; BR-00.02, BR-04.11, BR-13.03, Workflow 03-A §15/S08).
// The cashier requests at the counter of the sale; an independent checker approves through F0-B.
// Activation (sales-void.adapter) reverses stock, receivable and cash in ONE transaction with
// compensating records and the database witness of migration 000077. Same day only (BR-SAL-10,
// Owner decision); a paid sale is refunded from the requesting cashier's open drawer.

type Trx = Transaction<DatabaseSchema>;
export const SALES_VOID_SUBJECT = 'sales.order_void';
export const SALES_VOID_ACTION = 'sales.order.void';
export const SALES_VOID_REASON_MODULE = 'sales.void';
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
export const salesVoidInput = z
  .object({
    expected_version: z.number().int().positive().max(2147483646),
    reason_code_id: uuid,
    note: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

export type SalesVoidRow = {
  id: string;
  company_id: string;
  sales_order_id: string;
  sales_invoice_id: string;
  branch_id: string;
  counter_id: string;
  status: 'REQUESTED' | 'POSTED' | 'LAPSED';
  version_no: number;
  reason_code_id: string;
  note: string | null;
  refund_amount: string;
  refund_cash_session_id: string | null;
  requested_by: string;
  requested_at: string;
  approval_request_id: string | null;
  snapshot_json: JsonValue;
  snapshot_hash: string;
  posted_at: string | null;
};
type Facts = {
  order: {
    id: string;
    document_no: string;
    status: string;
    version_no: number;
    branch_id: string;
    counter_id: string | null;
    fulfillment_type: string;
  };
  invoice: {
    id: string;
    document_no: string;
    status: string;
    customer_id: string;
    original_amount: string;
    invoice_date: string;
  } | null;
  inventory_posting_id: string | null;
  paid: string;
  non_cash: number;
  /** RET: returns of this invoice that still count (a voided sale cannot also be returned). */
  returns: number;
  today: string;
  lines: {
    order_item_id: string;
    sku_id: string;
    stock_location_id: string;
    quantity: string;
    unit_cost: string | null;
  }[];
};

const conflict = (message: string, retryable = false) =>
  new AppError(409, 'STATE_CONFLICT', message, retryable);
const unavailable = (message: string) => new AppError(409, 'DEPENDENCY_UNAVAILABLE', message);
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;
const record = (value: object) => JSON.parse(JSON.stringify(value)) as Record<string, JsonValue>;
const columns = sql`id,company_id,sales_order_id,sales_invoice_id,branch_id,counter_id,status,version_no,
  reason_code_id,note,refund_amount::text,refund_cash_session_id,requested_by,requested_at,
  approval_request_id,snapshot_json,snapshot_hash,posted_at`;

/** Reasons a posted sale cannot be voided right now (shown to the cashier before requesting). */
export type SalesVoidBlocker =
  | 'NOT_POSTED'
  | 'NOT_PICKUP'
  | 'NOT_TODAY'
  | 'NON_CASH_PAYMENT'
  | 'DRAWER_REQUIRED'
  | 'DRAWER_SHORT'
  | 'PENDING_REQUEST'
  | 'HAS_RETURN';

@Injectable()
export class SalesVoidService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
    @Inject(SalesDraftRuntime) readonly runtime: SalesDraftRuntime,
    @Inject(AuditService) readonly audit: AuditService,
    @Inject(OutboxService) readonly outbox: OutboxService,
    @Inject(IdempotencyService) readonly idempotency: IdempotencyService,
    @Inject(InventoryPostingService) readonly inventory: InventoryPostingService,
    @Inject(ApprovalRequestService) readonly requests: ApprovalRequestService,
  ) {}

  // The receivable writer requires read committed (000060).
  private async transaction<T>(work: (trx: Trx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.db.transaction().setIsolationLevel('read committed').execute(work);
      } catch (error) {
        const e = error as { code?: string; constraint?: string };
        if (attempt < 2 && e.code === '23505' && e.constraint === 'idempotency_keys_scope_key_uq')
          continue;
        if (e.code === '23505' && e.constraint === 'sales_order_voids_live_uq')
          throw conflict('Penjualan ini sudah punya pengajuan batal.');
        if (e.code === '40001' || e.code === '40P01' || e.code === '55P03')
          throw conflict('Penjualan sedang diproses bersamaan; muat ulang lalu coba lagi.', true);
        throw error;
      }
    }
  }

  /** Server facts of one sale; every later decision is recomputed from these, never from the client. */
  async facts(trx: Trx, companyId: string, orderId: string): Promise<Facts> {
    const order = (
      await sql<
        Facts['order']
      >`SELECT id,document_no,status,version_no,branch_id,counter_id,fulfillment_type
        FROM sales_orders WHERE company_id=${companyId} AND id=${orderId}::uuid`.execute(trx)
    ).rows[0];
    if (!order) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Penjualan tidak ditemukan.');
    const posting = (
      await sql<{
        sales_invoice_id: string;
        inventory_posting_id: string;
      }>`SELECT sales_invoice_id,inventory_posting_id FROM sales_order_postings
        WHERE company_id=${companyId} AND sales_order_id=${orderId}::uuid`.execute(trx)
    ).rows[0];
    const invoice = posting
      ? ((
          await sql<NonNullable<Facts['invoice']>>`SELECT id,document_no,status,customer_id,
            original_amount::text,invoice_date::text FROM sales_invoices
            WHERE company_id=${companyId} AND id=${posting.sales_invoice_id}::uuid`.execute(trx)
        ).rows[0] ?? null)
      : null;
    const money = (
      await sql<{
        paid: string;
        non_cash: number;
      }>`SELECT coalesce(sum(a.amount),0)::numeric(19,2)::text paid,
          count(*) FILTER (WHERE NOT EXISTS(SELECT 1 FROM payment_cash_tenders t
            WHERE t.company_id=a.company_id AND t.payment_line_id=a.payment_line_id))::int non_cash
        FROM payment_allocations a
        WHERE a.company_id=${companyId} AND a.sales_invoice_id=${invoice?.id ?? null}::uuid`.execute(
        trx,
      )
    ).rows[0]!;
    const returns = invoice
      ? (
          await sql<{ n: number }>`SELECT count(*)::int n FROM sales_returns r
            LEFT JOIN approval_requests a ON a.company_id=r.company_id AND a.id=r.approval_request_id
            WHERE r.company_id=${companyId} AND r.sales_invoice_id=${invoice.id}::uuid
              AND sales_return_is_live(r.status,a.status)`.execute(trx)
        ).rows[0]!.n
      : 0;
    const lines = posting
      ? (
          await sql<{
            order_item_id: string;
            sku_id: string;
            stock_location_id: string;
            quantity: string;
            unit_cost: string | null;
          }>`SELECT reference_line_id order_item_id,sku_id,stock_location_id,
              (-qty_delta_base)::text quantity,unit_cost::text
            FROM inventory_ledger WHERE company_id=${companyId}
              AND inventory_posting_id=${posting.inventory_posting_id}::uuid ORDER BY sequence_no`.execute(
            trx,
          )
        ).rows
      : [];
    const today = (
      await sql<{
        day: string;
      }>`SELECT to_char(clock_timestamp() AT TIME ZONE 'Asia/Jakarta','YYYY-MM-DD') AS "day"`.execute(
        trx,
      )
    ).rows[0]!.day;
    return {
      order,
      invoice,
      inventory_posting_id: posting?.inventory_posting_id ?? null,
      paid: money.paid,
      non_cash: money.non_cash,
      returns,
      today,
      lines,
    };
  }

  /** Canonical approval payload: what the checker approves and what activation must still find. */
  payload(
    facts: Facts,
    request: {
      reason_code_id: string;
      note: string | null;
      refund_cash_session_id: string | null;
      requested_by: string;
    },
  ): JsonValue {
    return json({
      order: {
        id: facts.order.id,
        document_no: facts.order.document_no,
        version_no: facts.order.version_no,
        branch_id: facts.order.branch_id,
        counter_id: facts.order.counter_id,
      },
      invoice: facts.invoice && {
        id: facts.invoice.id,
        document_no: facts.invoice.document_no,
        customer_id: facts.invoice.customer_id,
        original_amount: facts.invoice.original_amount,
        invoice_date: facts.invoice.invoice_date,
      },
      inventory_posting_id: facts.inventory_posting_id,
      refund_amount: facts.paid,
      refund_cash_session_id: request.refund_cash_session_id,
      lines: facts.lines,
      reason_code_id: request.reason_code_id,
      note: request.note,
      requested_by: request.requested_by,
    });
  }

  private blockers(facts: Facts): SalesVoidBlocker[] {
    const out: SalesVoidBlocker[] = [];
    if (facts.order.status !== 'POSTED' || facts.invoice?.status !== 'POSTED')
      out.push('NOT_POSTED');
    if (facts.order.fulfillment_type !== 'PICKUP') out.push('NOT_PICKUP');
    if (facts.invoice && facts.invoice.invoice_date !== facts.today) out.push('NOT_TODAY');
    if (facts.non_cash > 0) out.push('NON_CASH_PAYMENT');
    if (facts.returns > 0) out.push('HAS_RETURN');
    return out;
  }

  private static readonly messages: Record<SalesVoidBlocker, string> = {
    NOT_POSTED: 'Hanya penjualan yang sudah diposting yang bisa dibatalkan.',
    NOT_PICKUP: 'Pembatalan penjualan antar belum tersedia.',
    NOT_TODAY: 'Penjualan hanya bisa dibatalkan pada hari yang sama.',
    NON_CASH_PAYMENT: 'Penjualan dengan pembayaran non-tunai belum bisa dibatalkan di sini.',
    DRAWER_REQUIRED: 'Buka laci kas Anda di loket ini untuk mengembalikan uang pembeli.',
    DRAWER_SHORT: 'Uang di laci kas tidak cukup untuk dikembalikan.',
    PENDING_REQUEST: 'Penjualan ini sudah punya pengajuan batal yang menunggu pemeriksa.',
    HAS_RETURN: 'Penjualan ini sudah punya retur; selesaikan lewat retur, bukan pembatalan.',
  };
  private refuse(blocker: SalesVoidBlocker): never {
    if (blocker === 'NOT_PICKUP' || blocker === 'NON_CASH_PAYMENT')
      throw unavailable(SalesVoidService.messages[blocker]);
    throw conflict(SalesVoidService.messages[blocker]);
  }

  private async drawer(trx: Trx, actor: ActorContext, branchId: string, counterId: string) {
    return (
      (
        await sql<{
          id: string;
          document_no: string;
          expected_amount: string;
        }>`SELECT id,document_no,expected_amount_cache::text expected_amount FROM cash_sessions
          WHERE company_id=${actor.companyId} AND branch_id=${branchId}::uuid AND counter_id=${counterId}::uuid
            AND cashier_id=${actor.userId} AND status='OPEN'`.execute(trx)
      ).rows[0] ?? null
    );
  }

  private async live(trx: Trx, companyId: string, orderId: string) {
    return (
      await sql<SalesVoidRow & { approval_status: string | null }>`SELECT ${sql.raw(
        'v.id,v.company_id,v.sales_order_id,v.sales_invoice_id,v.branch_id,v.counter_id,v.status,v.version_no,v.reason_code_id,v.note,v.refund_amount::text,v.refund_cash_session_id,v.requested_by,v.requested_at,v.approval_request_id,v.snapshot_json,v.snapshot_hash,v.posted_at',
      )},r.status approval_status FROM sales_order_voids v
        LEFT JOIN approval_requests r ON r.company_id=v.company_id AND r.id=v.approval_request_id
        WHERE v.company_id=${companyId} AND v.sales_order_id=${orderId}::uuid AND v.status IN ('REQUESTED','POSTED')`.execute(
        trx,
      )
    ).rows[0];
  }

  /** What the cashier sees before requesting: eligibility, reasons, refund and drawer, open request. */
  async context(actor: ActorContext, rawId: string, rawContext: SalesPosContext) {
    const id = uuid.parse(rawId),
      context = parseSalesPosContext(rawContext);
    return this.transaction(async (trx) => {
      await authorizeSalesVoid(trx, actor, this.access, this.runtime, context, id);
      const facts = await this.facts(trx, actor.companyId, id);
      const blockers = this.blockers(facts);
      const drawer =
        scaled(facts.paid, 2) > 0n
          ? await this.drawer(trx, actor, facts.order.branch_id, context.counter_id)
          : null;
      if (scaled(facts.paid, 2) > 0n) {
        if (!drawer) blockers.push('DRAWER_REQUIRED');
        else if (scaled(drawer.expected_amount, 2) < scaled(facts.paid, 2))
          blockers.push('DRAWER_SHORT');
      }
      const current = await this.live(trx, actor.companyId, id);
      if (
        current?.status === 'REQUESTED' &&
        ['PENDING', 'IN_REVIEW'].includes(current.approval_status ?? '')
      )
        blockers.push('PENDING_REQUEST');
      const reasons = (
        await sql<{
          id: string;
          name: string;
          requires_note: boolean;
        }>`SELECT id,name,requires_note FROM reason_codes WHERE company_id=${actor.companyId}
          AND module=${SALES_VOID_REASON_MODULE} AND active AND deleted_at IS NULL ORDER BY name,id`.execute(
          trx,
        )
      ).rows;
      return json({
        order: {
          id: facts.order.id,
          document_no: facts.order.document_no,
          status: facts.order.status,
          version_no: facts.order.version_no,
        },
        invoice: facts.invoice && {
          document_no: facts.invoice.document_no,
          original_amount: facts.invoice.original_amount,
          invoice_date: facts.invoice.invoice_date,
        },
        refund_amount: facts.paid,
        drawer,
        eligible: blockers.length === 0 && reasons.length > 0,
        blockers,
        reasons,
        current: current
          ? {
              id: current.id,
              status: current.status,
              approval_request_id: current.approval_request_id,
              approval_status: current.approval_status,
              refund_amount: current.refund_amount,
              requested_at: current.requested_at,
              posted_at: current.posted_at,
            }
          : null,
      });
    });
  }

  /** SAL-09: create the void request and its F0-B approval request atomically. */
  async request(
    actor: ActorContext,
    key: string,
    rawId: string,
    raw: unknown,
    rawContext: SalesPosContext,
  ) {
    const id = uuid.parse(rawId),
      input = salesVoidInput.parse(raw),
      context = parseSalesPosContext(rawContext);
    return this.transaction(async (trx) => {
      await authorizeSalesVoid(trx, actor, this.access, this.runtime, context, id);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: SALES_VOID_ACTION,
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
          throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Kunci terikat pada penjualan lain.');
        return claim.responseJson;
      }
      // Same lock order as cash payment posting: the invoice is held before money facts are read.
      await sql`SELECT i.id FROM sales_invoices i JOIN sales_order_postings p ON p.company_id=i.company_id
        AND p.sales_invoice_id=i.id WHERE p.company_id=${actor.companyId} AND p.sales_order_id=${id}::uuid
        FOR UPDATE OF i`.execute(trx);
      const facts = await this.facts(trx, actor.companyId, id);
      if (facts.order.version_no !== input.expected_version)
        throw new AppError(409, 'VERSION_CONFLICT', 'Versi penjualan berubah; muat ulang.');
      const blocked = this.blockers(facts)[0];
      if (blocked) this.refuse(blocked);
      const invoice = facts.invoice!;

      const reason = (
        await sql<{ requires_note: boolean; requires_attachment: boolean }>`SELECT requires_note,
          requires_attachment FROM reason_codes WHERE company_id=${actor.companyId}
          AND id=${input.reason_code_id}::uuid AND module=${SALES_VOID_REASON_MODULE} AND active
          AND deleted_at IS NULL FOR SHARE`.execute(trx)
      ).rows[0];
      if (!reason)
        throw AppError.validation(
          'reason_code_id',
          'REASON_REQUIRED',
          'Pilih alasan pembatalan penjualan yang aktif.',
        );
      if (reason.requires_note && !input.note)
        throw AppError.validation(
          'note',
          'REASON_NOTE_REQUIRED',
          'Alasan ini wajib diberi catatan.',
        );
      if (reason.requires_attachment)
        throw unavailable('Alasan yang wajib lampiran belum didukung untuk pembatalan penjualan.');

      // A request the checker already ended without approval lapses, so the sale can be requested again.
      const current = await this.live(trx, actor.companyId, id);
      if (current) {
        if (current.status === 'POSTED') throw conflict('Penjualan ini sudah dibatalkan.');
        if (
          !['REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED'].includes(current.approval_status ?? '')
        )
          this.refuse('PENDING_REQUEST');
        await sql`UPDATE sales_order_voids SET status='LAPSED',version_no=version_no+1,lapsed_at=clock_timestamp()
          WHERE company_id=${actor.companyId} AND id=${current.id}`.execute(trx);
      }

      let refundSession: string | null = null;
      if (scaled(facts.paid, 2) > 0n) {
        const drawer = await this.drawer(trx, actor, facts.order.branch_id, context.counter_id);
        if (!drawer) this.refuse('DRAWER_REQUIRED');
        if (scaled(drawer.expected_amount, 2) < scaled(facts.paid, 2)) this.refuse('DRAWER_SHORT');
        refundSession = drawer.id;
      }
      const voidId = randomUUID();
      const request = {
        reason_code_id: input.reason_code_id,
        note: input.note ?? null,
        refund_cash_session_id: refundSession,
        requested_by: actor.userId,
      };
      const payload = this.payload(facts, request);
      const hash = this.idempotency.requestHash(payload);
      await sql`INSERT INTO sales_order_voids(id,company_id,sales_order_id,sales_invoice_id,branch_id,counter_id,
          status,reason_code_id,note,refund_amount,refund_cash_session_id,requested_by,requested_session_id,
          snapshot_json,snapshot_hash)
        VALUES(${voidId},${actor.companyId},${id}::uuid,${invoice.id}::uuid,${facts.order.branch_id}::uuid,
          ${context.counter_id}::uuid,'REQUESTED',${input.reason_code_id}::uuid,${request.note},
          ${facts.paid}::numeric,${refundSession}::uuid,${actor.userId},${actor.sessionId},
          ${JSON.stringify(payload)}::jsonb,${hash})`.execute(trx);
      const approval = await this.requests.createWithinTransaction(
        trx,
        actor,
        `sales-void:${voidId}`,
        {
          subjectType: SALES_VOID_SUBJECT,
          subjectId: voidId,
          actionCode: SALES_VOID_ACTION,
          proposedPayload: payload,
          payloadSchemaVersion: 1,
          expectedSubjectVersion: 1,
        },
      );
      await sql`UPDATE sales_order_voids SET approval_request_id=${approval.id}::uuid
        WHERE company_id=${actor.companyId} AND id=${voidId}`.execute(trx);

      const result = {
        id: voidId,
        sales_order_id: id,
        order_document_no: facts.order.document_no,
        invoice_document_no: invoice.document_no,
        status: 'REQUESTED' as const,
        refund_amount: facts.paid,
        refund_cash_session_id: refundSession,
        approval: { id: approval.id, document_no: approval.document_no, status: approval.status },
      };
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'sales.order.void_requested',
        entityType: 'sales_order',
        entityId: id,
        requestId: actor.requestId,
        branchId: facts.order.branch_id,
        after: json({ ...result, snapshot_hash: hash }),
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'sales_order',
        aggregateId: id,
        eventType: 'sales.order.void_requested',
        requestId: actor.requestId,
        payload: record(result),
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 202,
        responseJson: json(result),
        resourceType: 'sales_order',
        resourceId: id,
      });
      return json(result);
    });
  }

  /**
   * What the Pemeriksa reads before deciding (no raw ids): the sale, money and goods involved and
   * exactly what approving will do. Read from the database, never from the client.
   */
  async describe(trx: Trx, row: SalesVoidRow): Promise<JsonValue> {
    const head = (
      await sql<{
        order_no: string;
        invoice_no: string;
        invoice_date: string;
        total: string;
        customer: string | null;
        requester: string;
        reason: string;
        drawer: string | null;
      }>`SELECT o.document_no order_no,i.document_no invoice_no,i.invoice_date::text invoice_date,
          i.original_amount::text total,c.name customer,COALESCE(e.full_name,u.username) requester,
          r.name reason,cs.document_no drawer
        FROM sales_order_voids v
        JOIN sales_orders o ON o.company_id=v.company_id AND o.id=v.sales_order_id
        JOIN sales_invoices i ON i.company_id=v.company_id AND i.id=v.sales_invoice_id
        LEFT JOIN customers c ON c.company_id=i.company_id AND c.id=i.customer_id
        JOIN users u ON u.company_id=v.company_id AND u.id=v.requested_by
        LEFT JOIN employees e ON e.company_id=u.company_id AND e.id=u.employee_id
        JOIN reason_codes r ON r.company_id=v.company_id AND r.id=v.reason_code_id
        LEFT JOIN cash_sessions cs ON cs.company_id=v.company_id AND cs.id=v.refund_cash_session_id
        WHERE v.company_id=${row.company_id} AND v.id=${row.id}::uuid`.execute(trx)
    ).rows[0]!;
    const goods = (
      await sql<{ line: string }>`SELECT left(p.name || ' (' || s.sku || '): ' ||
          trim_scale(l.qty)::text || ' ' || u.code,240) line
        FROM sales_order_items l
        JOIN product_skus s ON s.company_id=l.company_id AND s.id=l.sku_id
        JOIN products p ON p.company_id=s.company_id AND p.id=s.product_id
        JOIN units u ON u.company_id=l.company_id AND u.id=l.unit_id
        WHERE l.company_id=${row.company_id} AND l.sales_order_id=${row.sales_order_id}::uuid
        ORDER BY l.line_no`.execute(trx)
    ).rows.map((r) => r.line);
    const rupiah = (value: string) =>
      'Rp ' + new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 }).format(Number(value));
    const refund = scaled(row.refund_amount, 2) > 0n;
    return json({
      penjualan: head.order_no,
      faktur: head.invoice_no,
      tanggal_faktur: head.invoice_date,
      pelanggan: head.customer ?? 'Umum',
      diajukan_oleh: head.requester,
      alasan: head.reason,
      catatan: row.note ?? '—',
      total_faktur: rupiah(head.total),
      uang_dikembalikan: refund ? rupiah(row.refund_amount) : 'Tidak ada (belum dibayar)',
      laci_kas: head.drawer ?? '—',
      barang: goods,
      status_pengajuan:
        row.status === 'POSTED'
          ? 'Sudah dibatalkan'
          : row.status === 'LAPSED'
            ? 'Gugur (tidak disetujui)'
            : 'Menunggu keputusan',
      jika_disetujui: [
        'Barang kembali ke stok di lokasi asalnya dengan harga pokok semula',
        'Faktur dibalik dan tagihan pelanggan menjadi nol',
        ...(refund
          ? [`Uang ${rupiah(row.refund_amount)} keluar dari laci kas ${head.drawer ?? ''}`.trim()]
          : []),
        'Status penjualan menjadi BATAL; riwayat lama tetap tersimpan',
      ],
    });
  }

  async row(trx: Trx, companyId: string, voidId: string, lock = false): Promise<SalesVoidRow> {
    const row = (
      await sql<SalesVoidRow>`SELECT ${columns} FROM sales_order_voids
        WHERE company_id=${companyId} AND id=${voidId}::uuid ${lock ? sql`FOR UPDATE` : sql``}`.execute(
        trx,
      )
    ).rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Pengajuan batal tidak ditemukan.');
    return row;
  }

  /** Payload recomputed from the database now; equal to the stored one while nothing changed. */
  async canonical(trx: Trx, row: SalesVoidRow): Promise<JsonValue> {
    return this.payload(await this.facts(trx, row.company_id, row.sales_order_id), row);
  }

  async lock(trx: Trx, companyId: string, voidId: string) {
    const row = await this.row(trx, companyId, voidId, true);
    await sql`SELECT id FROM sales_orders WHERE company_id=${companyId} AND id=${row.sales_order_id}
      FOR UPDATE`.execute(trx);
    await sql`SELECT id FROM sales_invoices WHERE company_id=${companyId} AND id=${row.sales_invoice_id}
      FOR UPDATE`.execute(trx);
    if (row.refund_cash_session_id)
      await sql`SELECT id FROM cash_sessions WHERE company_id=${companyId} AND id=${row.refund_cash_session_id}
        FOR UPDATE`.execute(trx);
  }

  /**
   * Activation by the approving checker, inside the F0-B approval transaction. Every effect is a
   * compensating record; the deferred witness check of 000077 reconciles them at commit.
   */
  async activate(trx: Trx, actor: ActorContext, voidId: string) {
    const row = await this.row(trx, actor.companyId, voidId, true);
    if (row.status !== 'REQUESTED') throw conflict('Pengajuan batal ini sudah selesai.');
    const facts = await this.facts(trx, actor.companyId, row.sales_order_id);
    if (this.idempotency.requestHash(this.payload(facts, row)) !== row.snapshot_hash)
      throw conflict('Penjualan berubah sejak diajukan (mis. ada pembayaran baru); ajukan ulang.');
    const blocked = this.blockers(facts)[0];
    if (blocked) this.refuse(blocked);
    const invoice = facts.invoice!;
    if (!facts.inventory_posting_id || !facts.lines.length)
      throw conflict('Jejak stok penjualan tidak lengkap.');
    const refund = row.refund_amount;
    let expectedAfter: string | null = null;
    if (row.refund_cash_session_id) {
      const session = (
        await sql<{
          status: string;
          expected: string;
        }>`SELECT status,expected_amount_cache::text expected
          FROM cash_sessions WHERE company_id=${actor.companyId} AND id=${row.refund_cash_session_id}
          FOR UPDATE`.execute(trx)
      ).rows[0];
      if (session?.status !== 'OPEN')
        throw conflict('Laci kas kasir sudah tidak terbuka; minta kasir mengajukan ulang.');
      const after = scaled(session.expected, 2) - scaled(refund, 2);
      if (after < 0n) this.refuse('DRAWER_SHORT');
      expectedAfter = formatted(after, 2);
    }
    const at = (
      await sql<{ at: Date }>`SELECT clock_timestamp() AS "at"`.execute(trx)
    ).rows[0]!.at.toISOString();

    // 1. Stock comes back at the cost it left with (one REVERSAL of the sale's own issue).
    const stock = await this.inventory.postBatchWithinTransaction(
      trx,
      actor,
      `sales.order.void:${voidId}`,
      facts.lines.map((line) => ({
        posting_type: 'REVERSAL' as const,
        movement_type: 'REVERSAL' as const,
        stock_location_id: line.stock_location_id,
        sku_id: line.sku_id,
        quantity: line.quantity,
        unit_cost: line.unit_cost,
        occurred_at: at,
        reference_type: 'SALES_ORDER_VOID',
        reference_id: voidId,
        reference_line_id: line.order_item_id,
        reason_code_id: row.reason_code_id,
        reversal_of_id: facts.inventory_posting_id,
        correlation_id: row.sales_order_id,
      })),
    );
    // 2. Receivable: the invoice is reversed; money already paid is owed back and refunded.
    const receivablePostingId = randomUUID();
    await sql`INSERT INTO receivable_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
        customer_id,sales_invoice_id,entry_type,amount_delta,reference_type,reference_id)
      VALUES(${randomUUID()},${actor.companyId},${receivablePostingId},1,${at}::timestamptz,${actor.userId},
        ${invoice.customer_id}::uuid,${invoice.id}::uuid,'INVOICE_VOID',-${invoice.original_amount}::numeric,
        'sales_order_void',${voidId}::uuid)`.execute(trx);
    let cashPostingId: string | null = null;
    if (row.refund_cash_session_id && expectedAfter !== null) {
      await sql`INSERT INTO receivable_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
          customer_id,sales_invoice_id,entry_type,amount_delta,reference_type,reference_id)
        VALUES(${randomUUID()},${actor.companyId},${receivablePostingId},2,${at}::timestamptz,${actor.userId},
          ${invoice.customer_id}::uuid,${invoice.id}::uuid,'VOID_REFUND',${refund}::numeric,
          'sales_order_void',${voidId}::uuid)`.execute(trx);
      // 3. Cash leaves the requesting cashier's open drawer.
      cashPostingId = randomUUID();
      await sql`INSERT INTO cash_movements(id,company_id,posting_id,sequence_no,occurred_at,created_by,
          cash_session_id,movement_type,amount_delta,reference_type,reference_id,reason_code_id)
        VALUES(${randomUUID()},${actor.companyId},${cashPostingId},1,${at}::timestamptz,${actor.userId},
          ${row.refund_cash_session_id}::uuid,'SALES_VOID_REFUND',-${refund}::numeric,'sales_order_void',
          ${voidId}::uuid,${row.reason_code_id}::uuid)`.execute(trx);
      await sql`UPDATE cash_sessions SET expected_amount_cache=${expectedAfter}::numeric,version_no=version_no+1,
          updated_at=${at}::timestamptz,updated_by=${actor.userId}
        WHERE company_id=${actor.companyId} AND id=${row.refund_cash_session_id}::uuid`.execute(
        trx,
      );
    }
    // 4. Witness first, then invoice and order (their guards require this transaction's witness).
    const versionAfter = facts.order.version_no + 1;
    await sql`UPDATE sales_order_voids SET status='POSTED',version_no=version_no+1,void_txid=txid_current(),
        order_version_before=${facts.order.version_no},order_version_after=${versionAfter},
        inventory_posting_id=${stock.posting_id}::uuid,receivable_posting_id=${receivablePostingId}::uuid,
        cash_posting_id=${cashPostingId}::uuid,posted_at=${at}::timestamptz,posted_by=${actor.userId}
      WHERE company_id=${actor.companyId} AND id=${voidId}::uuid`.execute(trx);
    await sql`UPDATE sales_invoices SET status='REVERSED',version_no=version_no+1,updated_at=now(),
        updated_by=${actor.userId},cancelled_at=${at}::timestamptz,cancelled_by=${actor.userId},
        cancel_reason_code_id=${row.reason_code_id}::uuid
      WHERE company_id=${actor.companyId} AND id=${invoice.id}::uuid`.execute(trx);
    const updated = await sql`UPDATE sales_orders SET status='VOID',version_no=${versionAfter},
        updated_at=now(),updated_by=${actor.userId},cancelled_at=${at}::timestamptz,
        cancelled_by=${actor.userId},cancel_reason_code_id=${row.reason_code_id}::uuid
      WHERE company_id=${actor.companyId} AND id=${row.sales_order_id}::uuid
        AND version_no=${facts.order.version_no}`.execute(trx);
    if (updated.numAffectedRows !== 1n)
      throw conflict('Versi penjualan berubah; muat ulang.', true);

    const result = {
      id: voidId,
      version_no: row.version_no + 1,
      status: 'POSTED' as const,
      sales_order_id: row.sales_order_id,
      order_document_no: facts.order.document_no,
      order_status: 'VOID' as const,
      order_version_no: versionAfter,
      invoice_id: invoice.id,
      invoice_document_no: invoice.document_no,
      invoice_status: 'REVERSED' as const,
      reversed_amount: invoice.original_amount,
      refund_amount: refund,
      refund_cash_session_id: row.refund_cash_session_id,
      inventory_posting_id: stock.posting_id,
      receivable_posting_id: receivablePostingId,
      cash_posting_id: cashPostingId,
      posted_at: at,
    };
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: 'sales.invoice.reversed',
      entityType: 'sales_invoice',
      entityId: invoice.id,
      requestId: actor.requestId,
      branchId: row.branch_id,
      before: json({ status: 'POSTED' }),
      after: json(result),
    });
    return result;
  }
}
