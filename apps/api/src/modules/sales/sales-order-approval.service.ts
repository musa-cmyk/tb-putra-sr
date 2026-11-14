import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { DatabaseSchema, JsonValue } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import type { ApprovalRequestService } from '../approvals/approval-request.service.js';
import type {
  ApprovalAdapterContext,
  ApprovalSubjectActivationResult,
} from '../approvals/approval-subject-adapter.js';
import { manualProposalHash } from '../pricing/manual-price.contract.js';
import { exactProduct, formatted, scaled } from '../purchasing/purchasing-quantity.js';
import {
  authorizeSalesRecovery,
  type SalesConfirmGrant,
  readSalesCancelGrant,
} from './sales-confirm-authority.js';
import { parseSalesPosContext, type SalesPosContext } from './sales-draft-authority.js';
import { readSalesCustomerBinding } from './sales-customer-context.js';
import type {
  SalesManualPriceService,
  SalesManualProposalRow,
} from './sales-manual-price.service.js';
import {
  acquireSalesStockLocks,
  type SalesStockReservationService,
} from './sales-stock-reservation.service.js';

type Trx = Transaction<DatabaseSchema>;
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as JsonValue;
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
export const salesApprovalRecoveryInput = z
  .object({
    expected_version: z.number().int().positive().max(2147483646),
    approval_request_id: uuid,
    resolution: z.enum(['REVISE', 'CANCEL']),
    reason_code_id: uuid.optional(),
    note: z.string().trim().min(1).max(2000),
  })
  .strict()
  .superRefine((v, c) => {
    if (v.resolution === 'CANCEL' && !v.reason_code_id)
      c.addIssue({ code: 'custom', path: ['reason_code_id'], message: 'Alasan pembatalan wajib.' });
    if (v.resolution === 'REVISE' && v.reason_code_id)
      c.addIssue({
        code: 'custom',
        path: ['reason_code_id'],
        message: 'Alasan pembatalan hanya untuk CANCEL.',
      });
  });
export const SALES_ORDER_APPROVAL_SUBJECT = 'sales.order_confirmation',
  SALES_ORDER_APPROVAL_ACTION = 'sales.order.approve';
export type SalesApprovalAttempt = {
  id: string;
  company_id: string;
  sales_order_id: string;
  source_version: number;
  pending_version: number;
  proposal_id: string;
  maker_id: string;
  maker_session_id: string;
  maker_security_epoch: number;
  branch_id: string;
  warehouse_id: string;
  counter_id: string;
  snapshot_json: {
    proposal_hash: string;
    context: SalesPosContext;
    sources: { reservation_policy: unknown };
  };
  snapshot_hash: string;
  version_no: number;
};
const conflict = (message: string) => new AppError(409, 'VERSION_CONFLICT', message);

export class SalesOrderApprovalService {
  constructor(
    readonly manual: SalesManualPriceService,
    readonly requests: ApprovalRequestService,
    readonly reservations: SalesStockReservationService,
  ) {}
  get db() {
    return this.manual.db;
  }
  get access() {
    return this.manual.pricing.access;
  }
  context(a: SalesApprovalAttempt): SalesPosContext {
    return { branch_id: a.branch_id, warehouse_id: a.warehouse_id, counter_id: a.counter_id };
  }
  payload(a: SalesApprovalAttempt) {
    return json({ attempt_id: a.id, proposal_id: a.proposal_id, snapshot_hash: a.snapshot_hash });
  }
  async row(trx: Trx, actor: ActorContext, id: string) {
    await this.manual.runtime.assert(trx);
    const a = (
      await sql<SalesApprovalAttempt>`SELECT a.*,o.version_no FROM sales_order_approval_attempts a JOIN sales_orders o ON o.company_id=a.company_id AND o.id=a.sales_order_id WHERE a.company_id=${actor.companyId} AND a.id=${uuid.parse(id)}::uuid`.execute(
        trx,
      )
    ).rows[0];
    if (!a) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Pengajuan pesanan tidak tersedia.');
    if (manualProposalHash(a.snapshot_json) !== a.snapshot_hash)
      throw conflict('Hash attempt tidak cocok.');
    return a;
  }
  async header(trx: Trx, company: string, id: string) {
    return (
      await sql<{
        document_no: string;
        status: string;
        version_no: number;
        customer_id: string | null;
        settlement_intent: string | null;
        fulfillment_type: string;
        payment_status: string;
        posted_at: Date | null;
        posted_by: string | null;
        cancelled_at: Date | null;
        grand_total: string;
        fee_total: string;
        currency_code: string;
      }>`SELECT document_no,status,version_no,customer_id,settlement_intent,fulfillment_type,payment_status,posted_at,posted_by,cancelled_at,grand_total,fee_total,currency_code FROM sales_orders WHERE company_id=${company} AND id=${id}::uuid`.execute(
        trx,
      )
    ).rows[0]!;
  }
  private assertUnpaid(o: Awaited<ReturnType<SalesOrderApprovalService['header']>>) {
    if (o.payment_status !== 'NOT_STARTED' || o.posted_at || o.posted_by || o.cancelled_at)
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Pemulihan hanya sebelum pembayaran, posting dan pemenuhan.',
      );
  }
  // Pemeriksaan sumber server pada waktu sekarang, tanpa menulis harga/reservasi.
  async validateSources(
    trx: Trx,
    actor: ActorContext,
    p: SalesManualProposalRow,
    grant: SalesConfirmGrant,
  ) {
    const o = await this.header(trx, actor.companyId, p.sales_order_id);
    this.assertUnpaid(o);
    if (o.settlement_intent !== 'CASH' || o.fee_total !== '0.00' || o.currency_code !== 'IDR')
      throw new AppError(
        409,
        'DEPENDENCY_UNAVAILABLE',
        'Persetujuan ini hanya pelunasan tunai sintetis tanpa fee.',
      );
    if (!['PICKUP', 'DELIVERY'].includes(o.fulfillment_type))
      throw new AppError(409, 'DEPENDENCY_UNAVAILABLE', 'Jenis penyerahan tidak didukung.');
    const customer = await readSalesCustomerBinding(trx, actor.companyId, o.customer_id);
    const history = (
      await sql<{
        after_json: {
          lines: {
            id: string;
            lineage: {
              unit: {
                id: string;
                version_no: number;
                revision_no: number;
                conversion_to_base: string;
              };
              quote: unknown;
            };
          }[];
        };
      }>`SELECT after_json FROM audit_logs WHERE company_id=${actor.companyId} AND entity_id=${p.sales_order_id}::uuid AND action IN('sales.order.created','sales.order.updated') AND (after_json->'receipt'->>'version_no')::integer=${p.order_version} ORDER BY created_at DESC,id DESC`.execute(
        trx,
      )
    ).rows;
    if (history.length !== 1)
      throw conflict('Lineage writer tunggal diperlukan untuk pengajuan pesanan.');
    const rows = (
      await sql<{
        id: string;
        sku_id: string;
        unit_id: string;
        stock_location_id: string;
        qty: string;
        qty_base: string;
        conversion_to_base: string;
        selling_price: string;
        discount_amount: string;
      }>`SELECT id,sku_id,unit_id,stock_location_id,qty,qty_base,conversion_to_base,selling_price,discount_amount FROM sales_order_items WHERE company_id=${actor.companyId} AND sales_order_id=${p.sales_order_id}::uuid ORDER BY line_no FOR SHARE`.execute(
        trx,
      )
    ).rows;
    if (rows.length !== p.snapshot_json.lines.length)
      throw conflict('Baris proposal berbeda dari pesanan.');
    const asOf = (
      await sql<{ at: Date }>`SELECT clock_timestamp() at`.execute(trx)
    ).rows[0]!.at.toISOString();
    for (const line of rows) {
      const old = history[0]!.after_json.lines.find((l) => l.id === line.id)?.lineage;
      const unit = (
        await sql<{
          id: string;
          version_no: number;
          revision_no: number;
          conversion_to_base: string;
        }>`SELECT su.id,su.version_no,su.revision_no,su.conversion_to_base FROM sku_units su JOIN product_skus s ON s.company_id=su.company_id AND s.id=su.sku_id JOIN products p ON p.company_id=s.company_id AND p.id=s.product_id JOIN units u ON u.company_id=su.company_id AND u.id=su.unit_id WHERE su.company_id=${actor.companyId} AND su.sku_id=${line.sku_id}::uuid AND su.unit_id=${line.unit_id}::uuid AND su.active AND su.deleted_at IS NULL AND su.allow_sales AND su.effective_from<=${asOf}::timestamptz AND(su.effective_to IS NULL OR su.effective_to>${asOf}::timestamptz) AND s.active AND s.sales_enabled AND s.deleted_at IS NULL AND p.active AND p.deleted_at IS NULL AND u.active AND u.deleted_at IS NULL FOR SHARE OF su,s,p,u`.execute(
          trx,
        )
      ).rows;
      if (
        !old ||
        unit.length !== 1 ||
        (['id', 'version_no', 'revision_no', 'conversion_to_base'] as const).some(
          (k) => unit[0]![k] !== old.unit[k],
        ) ||
        exactProduct(line.qty, 4, line.conversion_to_base, 8, 4) !== line.qty_base
      )
        throw conflict('Sumber konversi berubah sejak draf.');
      const quote = await this.manual.resolver.resolveSalesConfirmWithinTransaction(
        grant,
        line.sku_id,
        line.unit_id,
        trx,
      );
      const material = (q: unknown) => {
        const x = q as Record<string, unknown>;
        return {
          source: x.source,
          context: x.context,
          approval: x.approval,
          tier: x.tier,
          selling_price: x.selling_price,
          minimum_price: x.minimum_price,
          effective_from: x.effective_from,
          effective_to: x.effective_to,
          customer_binding: x.customer_binding ?? null,
        };
      };
      if (manualProposalHash(material(quote)) !== manualProposalHash(material(old.quote)))
        throw conflict('Sumber harga/pelanggan berubah; revisi pengajuan.');
      const source = p.snapshot_json.lines.find((l) => l.line_id === line.id)?.current;
      if (
        !source ||
        line.selling_price !== source.selling_price ||
        line.discount_amount !== source.discount_amount
      )
        throw conflict('Harga draf berubah sejak proposal.');
      const location = (
        await sql`SELECT sl.id FROM stock_locations sl JOIN warehouses w ON w.company_id=sl.company_id AND w.id=sl.warehouse_id WHERE sl.company_id=${actor.companyId} AND sl.id=${line.stock_location_id}::uuid AND sl.branch_id=${p.branch_id}::uuid AND sl.warehouse_id=${p.warehouse_id}::uuid AND sl.location_type='WAREHOUSE' AND sl.active AND sl.deleted_at IS NULL AND sl.sellable AND w.active AND w.deleted_at IS NULL FOR SHARE OF sl,w`.execute(
          trx,
        )
      ).rows;
      if (!location.length) throw conflict('Lokasi sumber tidak lagi aktif/dapat dijual.');
    }
    const reservationPlan = await this.reservations.plan(grant, trx, o.fulfillment_type, rows);
    await acquireSalesStockLocks(trx, actor.companyId, rows);
    const demands = new Map<string, { sku: string; location: string; qty: bigint }>();
    for (const l of rows) {
      const key = l.sku_id + ':' + l.stock_location_id;
      demands.set(key, {
        sku: l.sku_id,
        location: l.stock_location_id,
        qty: (demands.get(key)?.qty ?? 0n) + scaled(l.qty_base, 4),
      });
    }
    const stock = [];
    for (const [, d] of [...demands].sort(([a], [b]) => a.localeCompare(b))) {
      const b = (
        await sql<{
          qty_balance: string;
          reserved_qty: string;
          available_qty: string;
        }>`SELECT qty_balance,reserved_qty,available_qty FROM stock_balances WHERE company_id=${actor.companyId} AND sku_id=${d.sku}::uuid AND stock_location_id=${d.location}::uuid FOR UPDATE`.execute(
          trx,
        )
      ).rows[0];
      const c = (
        await sql<{
          on_hand: string;
          reserved: string;
        }>`SELECT (SELECT coalesce(sum(qty_delta_base),0)::numeric(19,4)::text FROM inventory_ledger WHERE company_id=${actor.companyId} AND sku_id=${d.sku}::uuid AND stock_location_id=${d.location}::uuid) on_hand,(SELECT coalesce(sum(quantity_reserved_base-quantity_consumed_base),0)::numeric(19,4)::text FROM stock_reservations WHERE company_id=${actor.companyId} AND sku_id=${d.sku}::uuid AND stock_location_id=${d.location}::uuid AND status IN('ACTIVE','PARTIAL')) reserved`.execute(
          trx,
        )
      ).rows[0]!;
      if (!b || b.qty_balance !== c.on_hand || b.reserved_qty !== c.reserved)
        throw new AppError(409, 'DEPENDENCY_UNAVAILABLE', 'Stok belum direkonsiliasi.');
      if (scaled(b.available_qty, 4) < d.qty)
        throw new AppError(409, 'INSUFFICIENT_STOCK', 'Stok tersedia tidak cukup untuk pengajuan.');
      stock.push({
        sku_id: d.sku,
        stock_location_id: d.location,
        requested_qty_base: formatted(d.qty, 4),
        ...b,
      });
    }
    return {
      customer,
      stock,
      as_of: asOf,
      reservation_policy: reservationPlan?.policy ?? null,
      lines: rows,
    };
  }
  async submit(
    trx: Trx,
    actor: ActorContext,
    id: string,
    proposalId: string,
    context: SalesPosContext,
    grant: SalesConfirmGrant,
  ) {
    const p = await this.manual.proposal(trx, actor, proposalId),
      o = await this.header(trx, actor.companyId, id);
    if (
      p.sales_order_id !== id ||
      p.order_version !== o.version_no ||
      p.created_by !== actor.userId ||
      p.maker_session_id !== actor.sessionId ||
      p.maker_security_epoch !== actor.securityEpoch ||
      manualProposalHash(context) !== manualProposalHash(this.manual.context(p))
    )
      throw conflict('Proposal tidak terikat versi, maker dan konteks pesanan ini.');
    if (!['DRAFT', 'RETURNED'].includes(o.status))
      throw new AppError(409, 'STATE_CONFLICT', 'Pesanan tidak dapat diajukan.');
    const fresh = await this.manual.fresh(trx, p, actor.requestId);
    if (!fresh.approval_required)
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Gunakan penerapan biasa untuk harga yang tidak membutuhkan checker.',
      );
    if (
      (
        await sql`SELECT id FROM sales_manual_price_applications WHERE company_id=${actor.companyId} AND sales_order_id=${id}::uuid AND order_version_after>=${p.order_version} UNION ALL SELECT r.id FROM approval_requests r JOIN sales_manual_price_proposals prior ON prior.company_id=r.company_id AND prior.id=r.subject_id WHERE r.company_id=${actor.companyId} AND r.subject_type='sales.manual_price' AND prior.sales_order_id=${id}::uuid AND (r.subject_id=${p.id}::uuid OR r.status IN('PENDING','IN_REVIEW')) UNION ALL SELECT r.id FROM approval_requests r JOIN sales_order_approval_bindings b ON b.company_id=r.company_id AND b.approval_request_id=r.id JOIN sales_order_approval_attempts a ON a.company_id=b.company_id AND a.id=b.attempt_id WHERE r.company_id=${actor.companyId} AND a.sales_order_id=${id}::uuid AND r.status IN('PENDING','IN_REVIEW') UNION ALL SELECT id FROM sales_order_approval_attempts WHERE company_id=${actor.companyId} AND proposal_id=${p.id}::uuid`.execute(
          trx,
        )
      ).rows.length
    )
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Selesaikan permintaan lain yang masih terbuka, atau buat proposal baru setelah meninjau draf.',
      );
    const sources = await this.validateSources(trx, actor, p, grant),
      attemptId = randomUUID(),
      version = o.version_no + 1,
      snapshot = { proposal_hash: p.snapshot_hash, context, sources };
    await sql`INSERT INTO sales_order_approval_attempts(id,company_id,sales_order_id,source_version,pending_version,proposal_id,maker_id,maker_session_id,maker_security_epoch,branch_id,warehouse_id,counter_id,snapshot_json,snapshot_hash) VALUES(${attemptId},${actor.companyId},${id}::uuid,${o.version_no},${version},${p.id},${actor.userId},${actor.sessionId},${actor.securityEpoch},${context.branch_id},${context.warehouse_id},${context.counter_id},${JSON.stringify(snapshot)}::jsonb,${manualProposalHash(snapshot)})`.execute(
      trx,
    );
    await sql`UPDATE sales_orders SET status='PENDING_APPROVAL',version_no=${version},updated_by=${actor.userId},updated_at=now() WHERE company_id=${actor.companyId} AND id=${id}::uuid AND version_no=${o.version_no}`.execute(
      trx,
    );
    const a = await this.row(trx, actor, attemptId);
    const request = await this.requests.createWithinTransaction(trx, actor, randomUUID(), {
      subjectType: SALES_ORDER_APPROVAL_SUBJECT,
      subjectId: a.id,
      actionCode: SALES_ORDER_APPROVAL_ACTION,
      expectedSubjectVersion: version,
      payloadSchemaVersion: 1,
      proposedPayload: this.payload(a),
    });
    await sql`INSERT INTO sales_order_approval_bindings(company_id,attempt_id,approval_request_id) VALUES(${actor.companyId},${a.id},${request.id})`.execute(
      trx,
    );
    const receipt = {
      id,
      document_no: o.document_no,
      status: 'PENDING_APPROVAL',
      version_no: version,
      approval_request_id: request.id,
      approval_attempt_id: a.id,
      grand_total: o.grand_total,
      proposed_grand_total: fresh.totals.grand_total,
      reservation_ids: [],
      synthetic_demo_only: true,
      posting_available: false,
    };
    await this.evidence(
      trx,
      actor,
      id,
      context,
      'sales.order.approval_requested',
      { status: o.status, version_no: o.version_no },
      receipt,
    );
    return json(receipt);
  }
  async fresh(trx: Trx, actor: ActorContext, a: SalesApprovalAttempt) {
    const o = await this.header(trx, actor.companyId, a.sales_order_id);
    this.assertUnpaid(o);
    if (o.status !== 'PENDING_APPROVAL' || o.version_no !== a.pending_version)
      throw conflict('Versi/status pengajuan pesanan berubah.');
    const p = await this.manual.proposal(trx, actor, a.proposal_id);
    if (
      p.order_version !== a.source_version ||
      p.sales_order_id !== a.sales_order_id ||
      p.snapshot_hash !== a.snapshot_json.proposal_hash ||
      p.created_by !== a.maker_id ||
      p.maker_session_id !== a.maker_session_id ||
      p.maker_security_epoch !== a.maker_security_epoch
    )
      throw conflict('Binding attempt/proposal tidak cocok.');
    const evaluated = await this.manual.reevaluatePending(
      trx,
      p,
      a.id,
      a.pending_version,
      actor.requestId,
    );
    const sources = await this.validateSources(trx, actor, p, evaluated.confirmation);
    if (
      manualProposalHash(sources.reservation_policy) !==
      manualProposalHash(a.snapshot_json.sources.reservation_policy)
    )
      throw conflict('Konfigurasi reservasi berubah sejak pengajuan.');
    return { ...evaluated, p, o, sources };
  }
  async evidence(
    trx: Trx,
    actor: ActorContext,
    id: string,
    context: SalesPosContext,
    action: string,
    before: unknown,
    receipt: unknown,
  ) {
    await this.manual.pricing.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action,
      entityType: 'sales_order',
      entityId: id,
      branchId: context.branch_id,
      requestId: actor.requestId,
      before: json(before),
      after: json(receipt),
    });
    await this.manual.pricing.outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: 'sales_order',
      aggregateId: id,
      eventType: action,
      requestId: actor.requestId,
      payload: json(receipt) as Record<string, JsonValue>,
    });
  }
  async outcome(
    trx: Trx,
    actor: ActorContext,
    a: SalesApprovalAttempt,
    requestId: string,
    resolution: 'APPROVE' | 'RETURN' | 'REVISE' | 'CANCEL',
    note: string,
    extra: unknown = null,
    receiptExtras: Record<string, JsonValue> = {},
  ) {
    const o = await this.header(trx, actor.companyId, a.sales_order_id),
      status =
        resolution === 'APPROVE' ? 'APPROVED' : resolution === 'CANCEL' ? 'CANCELLED' : 'RETURNED';
    if (o.status !== 'PENDING_APPROVAL' || o.version_no !== a.pending_version)
      throw conflict('Pesanan tidak lagi menunggu versi attempt ini.');
    this.assertUnpaid(o);
    const receipt = {
      id: a.sales_order_id,
      document_no: o.document_no,
      status,
      version_no: o.version_no + 1,
      approval_request_id: requestId,
      approval_attempt_id: a.id,
      synthetic_demo_only: true,
      posting_available: false,
      ...receiptExtras,
    };
    await sql`INSERT INTO sales_order_approval_outcomes(id,company_id,attempt_id,approval_request_id,sales_order_id,order_version_before,order_version_after,resolution,actor_id,actor_session_id,note,snapshot_json,result_json) VALUES(${randomUUID()},${actor.companyId},${a.id},${requestId}::uuid,${a.sales_order_id},${o.version_no},${receipt.version_no},${resolution},${actor.userId},${actor.sessionId},${note},${JSON.stringify(extra)}::jsonb,${JSON.stringify(receipt)}::jsonb)`.execute(
      trx,
    );
    return receipt;
  }
  async recover(
    actor: ActorContext,
    key: string,
    rawId: string,
    raw: unknown,
    rawContext: SalesPosContext,
  ) {
    const id = uuid.parse(rawId),
      input = salesApprovalRecoveryInput.parse(raw),
      context = parseSalesPosContext(rawContext),
      idem = this.manual.pricing.idempotency;
    for (let retry = 0; ; retry++)
      try {
        return await this.db
          .transaction()
          .setIsolationLevel('serializable')
          .execute(async (trx) => {
            await this.manual.runtime.assert(trx);
            // F0-B mengunci request sebelum order; pemulihan mengikuti urutan itu.
            const request = (
              await sql<{
                id: string;
                subject_id: string;
                subject_type: string;
                action_code: string;
                subject_version_no: number;
                status: string;
                proposed_payload_json: JsonValue;
              }>`SELECT id,subject_id,subject_type,action_code,subject_version_no,status,proposed_payload_json FROM approval_requests WHERE company_id=${actor.companyId} AND id=${input.approval_request_id}::uuid FOR UPDATE`.execute(
                trx,
              )
            ).rows[0];
            const grant = await authorizeSalesRecovery(
              trx,
              actor,
              this.access,
              this.manual.runtime,
              context,
              id,
              input.resolution,
            );
            if (
              !request ||
              request.subject_type !== SALES_ORDER_APPROVAL_SUBJECT ||
              request.action_code !== SALES_ORDER_APPROVAL_ACTION
            )
              throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Request pemulihan tidak tersedia.');
            const a = await this.row(trx, actor, request.subject_id);
            const binding = (
              await sql`SELECT attempt_id FROM sales_order_approval_bindings WHERE company_id=${actor.companyId} AND attempt_id=${a.id} AND approval_request_id=${request.id} FOR SHARE`.execute(
                trx,
              )
            ).rows;
            if (
              !binding.length ||
              a.sales_order_id !== id ||
              a.pending_version !== request.subject_version_no ||
              manualProposalHash(this.context(a)) !== manualProposalHash(context) ||
              manualProposalHash(request.proposed_payload_json) !==
                manualProposalHash(this.payload(a))
            )
              throw conflict('Request tidak terikat pesanan/versi/konteks ini.');
            const claim = await idem.claim(trx, {
              companyId: actor.companyId,
              actorId: actor.userId,
              scope: 'sales.order.approval_recovery',
              key,
              requestHash: idem.requestHash({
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
                throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Receipt terikat pesanan berbeda.');
              return claim.responseJson;
            }
            const o = await this.header(trx, actor.companyId, id);
            if (o.version_no !== input.expected_version)
              throw conflict('Versi pesanan berubah; muat ulang.');
            if (!['REJECTED', 'CANCELLED', 'EXPIRED'].includes(request.status))
              throw new AppError(
                409,
                'STATE_CONFLICT',
                'Request harus sudah ditolak, dibatalkan atau kedaluwarsa secara canonical.',
              );
            let reason:
              | {
                  id: string;
                  version_no: number;
                  requires_note: boolean;
                  requires_attachment: boolean;
                }
              | undefined;
            if (input.resolution === 'CANCEL') {
              reason = (
                await sql<{
                  id: string;
                  version_no: number;
                  requires_note: boolean;
                  requires_attachment: boolean;
                }>`SELECT id,version_no,requires_note,requires_attachment FROM reason_codes WHERE company_id=${actor.companyId} AND id=${input.reason_code_id!}::uuid AND module='sales.cancel' AND active AND deleted_at IS NULL FOR SHARE`.execute(
                  trx,
                )
              ).rows[0];
              if (!reason)
                throw AppError.validation(
                  'reason_code_id',
                  'INVALID_REASON',
                  'Alasan pembatalan aktif diperlukan.',
                );
              if (reason.requires_attachment)
                throw new AppError(
                  409,
                  'DEPENDENCY_UNAVAILABLE',
                  'Alasan memerlukan lampiran pembatalan yang belum tersedia.',
                );
            }
            const receipt = await this.outcome(
              trx,
              actor,
              a,
              request.id,
              input.resolution,
              input.note,
              { request_status: request.status, reason: reason ?? null },
            );
            if (input.resolution === 'CANCEL') {
              const state = readSalesCancelGrant(grant, trx),
                plan = await this.reservations.planRelease(grant, trx);
              const cancelled = {
                ...receipt,
                released_reservation_ids: plan.rows.map((r) => r.id),
              };
              const snapshot = {
                context,
                reason,
                note: input.note,
                reservations: plan.rows,
                recovery_attempt_id: a.id,
              };
              await sql`INSERT INTO sales_order_cancellations(id,company_id,sales_order_id,order_version_before,order_version_after,actor_id,actor_session_id,reason_code_id,cancelled_at,snapshot_json,snapshot_hash,result_json) VALUES(${randomUUID()},${actor.companyId},${id},${o.version_no},${receipt.version_no},${actor.userId},${actor.sessionId},${reason!.id},${state.asOf}::timestamptz,${JSON.stringify(snapshot)}::jsonb,${manualProposalHash(snapshot)},${JSON.stringify(cancelled)}::jsonb)`.execute(
                trx,
              );
              await this.reservations.release(grant, trx, plan);
              await sql`UPDATE sales_orders SET status='CANCELLED',version_no=${receipt.version_no},cancelled_at=${state.asOf}::timestamptz,cancelled_by=${actor.userId},cancel_reason_code_id=${reason!.id},updated_by=${actor.userId},updated_at=now() WHERE company_id=${actor.companyId} AND id=${id}`.execute(
                trx,
              );
            } else
              await sql`UPDATE sales_orders SET status='RETURNED',version_no=${receipt.version_no},updated_by=${actor.userId},updated_at=now() WHERE company_id=${actor.companyId} AND id=${id}`.execute(
                trx,
              );
            await this.evidence(
              trx,
              actor,
              id,
              context,
              'sales.order.approval_recovered',
              { status: o.status, version_no: o.version_no },
              receipt,
            );
            await idem.complete(trx, {
              id: claim.id,
              actorId: actor.userId,
              responseCode: 200,
              responseJson: json(receipt),
              resourceType: 'sales_order',
              resourceId: id,
            });
            return json(receipt);
          });
      } catch (error) {
        const e = error as { code?: string };
        if (retry < 2 && ['40001', '40P01'].includes(e.code ?? '')) continue;
        if (['40001', '40P01'].includes(e.code ?? ''))
          throw new AppError(409, 'STATE_CONFLICT', 'Pesanan berubah bersamaan; muat ulang.', true);
        throw error;
      }
  }
  activation(
    context: ApprovalAdapterContext,
    a: SalesApprovalAttempt,
    receipt: { id: string; status: string; version_no: number },
    event: string,
  ): ApprovalSubjectActivationResult {
    return {
      subject: { ...context.subject, versionNo: receipt.version_no },
      safeResult: json(receipt),
      audit: {
        action: event,
        before: { status: 'PENDING_APPROVAL', version_no: a.pending_version },
        after: json(receipt),
      },
      event: {
        aggregateType: 'sales_order',
        aggregateId: a.sales_order_id,
        eventType: event,
        payload: json(receipt) as Record<string, JsonValue>,
      },
    };
  }
}
