import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import type {
  PricingResolverService,
  ConfiguredPriceSnapshot,
} from '../pricing/pricing-resolver.service.js';
import { priceMoney } from '../pricing/pricing.schemas.js';
import {
  manualNetAmounts,
  manualProposalHash,
  freezeManualSnapshot,
} from '../pricing/manual-price.contract.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';
import type { ApprovalRequestService } from '../approvals/approval-request.service.js';
import type { AttachmentEvidencePort } from '../files-reporting/attachment-evidence.js';
import type { SalesManualLimitService } from './sales-manual-limit.service.js';
import { SalesManualEvidenceReadService } from './sales-manual-evidence-read.service.js';
import { SalesDraftRuntime } from './sales-draft-runtime.js';
import { authorizeSalesDraftGrant, type SalesPosContext } from './sales-draft-authority.js';
import { authorizeSalesManualPosOperation } from './sales-manual-pos-authority.js';
import { calculateSalesDiscounts } from './sales-discount-calculation.js';
import { compareCombinedSalesAllowance } from './sales-combined-allowance.js';
import {
  simulateApprovedSalesDemoTotals,
  approvedSalesDemoProfile,
} from './sales-demo-calculation.js';
import { salesDraftDecision } from './sales-draft-calculation.js';
import { readSalesConfirmGrant, type SalesConfirmGrant } from './sales-confirm-authority.js';

import { bindSalesPendingRead, type SalesPendingReadPermit } from './sales-pending-read-permit.js';
import { authorizeSalesConfirm } from './sales-confirm-authority.js';
import { manualConfirmMaterial } from './sales-manual-confirm-material.js';

export const SALES_MANUAL_SUBJECT = 'sales.manual_price',
  SALES_MANUAL_ACTION = 'sales.manual_price.apply';
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
export const salesManualPriceInput = z
  .object({
    order_id: uuid,
    expected_order_version: z.number().int().min(1).max(2147483646),
    lines: z
      .array(
        z
          .object({
            line_id: uuid,
            price_override: priceMoney,
            line_discount_amount: priceMoney,
            reason_code_id: uuid.nullable().default(null),
            note: z.string().trim().max(1000).nullable().default(null),
            attachment_ids: z.array(uuid).default([]),
          })
          .strict(),
      )
      .min(1),
    invoice_discount_amount: priceMoney,
  })
  .strict();
export type SalesManualPriceInput = z.infer<typeof salesManualPriceInput>;
type Trx = Transaction<DatabaseSchema>;
type OrderRow = {
  id: string;
  version_no: number;
  payment_status: string;
  fee_total: string;
  currency_code: string;
  order_at: Date;
};
type LineRow = {
  id: string;
  line_no: number;
  sku_id: string;
  unit_id: string;
  stock_location_id: string;
  qty: string;
  conversion_to_base: string;
  qty_base: string;
  selling_price: string;
  discount_amount: string;
};
type Original = Pick<
  ConfiguredPriceSnapshot,
  | 'selling_price'
  | 'minimum_price'
  | 'source'
  | 'approval'
  | 'tier'
  | 'effective_from'
  | 'effective_to'
>;
type Evidence = Awaited<ReturnType<SalesManualEvidenceReadService['readWithinTransaction']>>;
type EvaluatedLine = {
  line_id: string;
  line_no: number;
  current: LineRow;
  original: Original;
  proposed_price: string;
  calculation: ReturnType<typeof calculateSalesDiscounts>['lines'][number];
  allowance: ReturnType<typeof compareCombinedSalesAllowance>;
  price_net: Omit<ReturnType<typeof manualNetAmounts>, 'total_discount_cents'>;
  evidence: Evidence | null;
};
export type SalesManualEvaluation = Awaited<
  ReturnType<SalesManualPriceService['evaluateWithinTransaction']>
>;
export type SalesManualProposalRow = {
  id: string;
  company_id: string;
  sales_order_id: string;
  order_version: number;
  branch_id: string;
  warehouse_id: string;
  counter_id: string;
  maker_session_id: string;
  maker_security_epoch: number;
  created_by: string;
  input_json: SalesManualPriceInput;
  snapshot_json: SalesManualEvaluation;
  snapshot_hash: string;
};
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;

export class SalesManualPriceService {
  readonly evidence: SalesManualEvidenceReadService;
  constructor(
    readonly db: Database,
    readonly resolver: PricingResolverService,
    readonly limits: SalesManualLimitService,
    readonly runtime = new SalesDraftRuntime(),
    files?: AttachmentEvidencePort,
  ) {
    this.evidence = new SalesManualEvidenceReadService(limits.pricing.access, runtime, files);
  }
  get pricing() {
    return this.limits.pricing;
  }
  private async transaction<T>(work: (trx: Trx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++)
      try {
        return await this.db.transaction().setIsolationLevel('serializable').execute(work);
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
        if ((code === '40001' || code === '40P01') && attempt < 2) continue;
        if (code === '40001' || code === '40P01')
          throw new AppError(409, 'STATE_CONFLICT', 'Sumber berubah bersamaan; muat ulang.', true);
        throw error;
      }
  }
  async lockOrder(trx: Trx, actor: ActorContext, id: string) {
    await this.runtime.assert(trx);
    const rows =
      await sql`SELECT id FROM sales_orders WHERE company_id=${actor.companyId} AND id=${uuid.parse(id)}::uuid FOR UPDATE`.execute(
        trx,
      );
    if (!rows.rows.length) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Order tidak tersedia.');
  }
  async proposal(trx: Trx, actor: ActorContext, id: string): Promise<SalesManualProposalRow> {
    await this.runtime.assert(trx);
    const row = (
      await sql<SalesManualProposalRow>`SELECT id,company_id,sales_order_id,order_version,branch_id,warehouse_id,counter_id,
      maker_session_id,maker_security_epoch,created_by,input_json,snapshot_json,snapshot_hash FROM sales_manual_price_proposals
      WHERE company_id=${actor.companyId} AND id=${uuid.parse(id)}::uuid`.execute(trx)
    ).rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Proposal harga tidak tersedia.');
    if (manualProposalHash(row.snapshot_json) !== row.snapshot_hash)
      throw new AppError(409, 'STATE_CONFLICT', 'Bukti proposal tidak cocok.');
    return row;
  }
  maker(row: SalesManualProposalRow, requestId: string): ActorContext {
    return {
      companyId: row.company_id,
      userId: row.created_by,
      sessionId: row.maker_session_id,
      securityEpoch: row.maker_security_epoch,
      requestId,
    };
  }
  context(row: SalesManualProposalRow): SalesPosContext {
    return { branch_id: row.branch_id, warehouse_id: row.warehouse_id, counter_id: row.counter_id };
  }
  safe(row: SalesManualProposalRow) {
    const snapshot = row.snapshot_json;
    return {
      id: row.id,
      order_id: row.sales_order_id,
      order_version: row.order_version,
      snapshot_hash: row.snapshot_hash,
      approval_required: snapshot.approval_required,
      usable_for_sale: false as const,
      final_authorized_price: null,
      lines: snapshot.lines.map((line) => ({
        line_id: line.line_id,
        original_price: line.original.selling_price,
        proposed_price: line.proposed_price,
        line_discount_amount: line.calculation.line_discount_amount,
        invoice_discount_allocated_amount: line.calculation.invoice_discount_allocated_amount,
        net_before_tax: line.calculation.net_before_tax,
      })),
      discount_total: snapshot.calculation.discount_total,
    };
  }
  async evaluateWithinTransaction(
    trx: Trx,
    actor: ActorContext,
    raw: unknown,
    context: SalesPosContext,
  ) {
    return this.evaluate(trx, actor, raw, context);
  }
  private async evaluate(
    trx: Trx,
    actor: ActorContext,
    raw: unknown,
    context: SalesPosContext,
    confirmation?: SalesConfirmGrant,
    pendingRead?: SalesPendingReadPermit,
  ) {
    const input = salesManualPriceInput.parse(raw);
    if (new Set(input.lines.flatMap((line) => line.attachment_ids)).size > 1)
      throw AppError.validation(
        'attachment_ids',
        'DEMO_FILE_LIMIT',
        'Demo menerima satu file unik untuk seluruh pengajuan.',
      );
    await authorizeSalesManualPosOperation(
      trx,
      actor,
      this.pricing.access,
      this.runtime,
      context,
      'PRICE_OVERRIDE',
    );
    const grant = await authorizeSalesDraftGrant(
      trx,
      actor,
      this.pricing.access,
      this.runtime,
      context,
      input.order_id,
      true,
      undefined,
      pendingRead,
    );
    const order = (
      await sql<OrderRow>`SELECT id,version_no,payment_status,fee_total,currency_code,order_at FROM sales_orders
      WHERE company_id=${actor.companyId} AND id=${input.order_id}::uuid FOR SHARE`.execute(trx)
    ).rows[0]!;
    if (order.version_no !== input.expected_order_version)
      throw new AppError(409, 'VERSION_CONFLICT', 'Order berubah; buat proposal baru.');
    if (
      order.payment_status !== 'NOT_STARTED' ||
      order.fee_total !== '0.00' ||
      order.currency_code !== 'IDR'
    )
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Tahap harga manual ini hanya DRAFT DEMO tanpa pembayaran/fee.',
      );
    const rows = (
      await sql<LineRow>`SELECT id,line_no,sku_id,unit_id,stock_location_id,qty,conversion_to_base,qty_base,selling_price,discount_amount
      FROM sales_order_items WHERE company_id=${actor.companyId} AND sales_order_id=${order.id}::uuid ORDER BY line_no FOR SHARE`.execute(
        trx,
      )
    ).rows;
    const changes = new Map(input.lines.map((line) => [line.line_id, line]));
    if (
      changes.size !== input.lines.length ||
      changes.size !== rows.length ||
      rows.some((row) => !changes.has(row.id))
    )
      throw AppError.validation(
        'lines',
        'EXACT_ORDER_LINES_REQUIRED',
        'Seluruh UUID baris order harus diberikan tepat sekali.',
      );
    // Lindungi sumber lama dari update/deaktivasi di antara resolve dan write.
    // Item/list baru tidak dapat backdate/approve sebelum order_at melalui port canonical.
    const skus = [...new Set(rows.map((row) => row.sku_id))];
    await sql`SELECT l.id FROM price_lists l WHERE l.company_id=${actor.companyId} AND EXISTS(SELECT 1 FROM price_list_items i
      WHERE i.company_id=l.company_id AND i.price_list_id=l.id AND i.sku_id IN (${sql.join(skus)})) ORDER BY l.id FOR SHARE`.execute(
      trx,
    );
    await sql`SELECT id FROM price_list_items WHERE company_id=${actor.companyId} AND sku_id IN (${sql.join(skus)}) ORDER BY id FOR SHARE`.execute(
      trx,
    );
    for (const row of rows) {
      await sql`SELECT s.id FROM product_skus s JOIN products p ON p.company_id=s.company_id AND p.id=s.product_id
        JOIN units u ON u.company_id=s.company_id AND u.id=${row.unit_id}::uuid WHERE s.company_id=${actor.companyId} AND s.id=${row.sku_id}::uuid FOR SHARE OF s,p,u`.execute(
        trx,
      );
      await sql`SELECT id FROM sku_units WHERE company_id=${actor.companyId} AND sku_id=${row.sku_id}::uuid AND unit_id=${row.unit_id}::uuid FOR SHARE`.execute(
        trx,
      );
    }
    const authority = await this.limits.resolveWithinTransaction(grant, trx);
    const calculation = calculateSalesDiscounts({
      company_id: actor.companyId,
      order_id: order.id,
      expected_order_version: order.version_no,
      lines: rows.map((row) => ({
        line_id: row.id,
        line_no: row.line_no,
        qty: row.qty,
        selling_price: changes.get(row.id)!.price_override,
        line_discount_amount: changes.get(row.id)!.line_discount_amount,
      })),
      invoice_discount_amount: input.invoice_discount_amount,
    });
    const evaluated: EvaluatedLine[] = [];
    let changed = false;
    for (const row of rows) {
      const target = changes.get(row.id)!,
        line = calculation.lines.find((line) => line.line_id === row.id)!;
      const source = confirmation
        ? await this.resolver.resolveSalesConfirmWithinTransaction(
            confirmation,
            row.sku_id,
            row.unit_id,
            trx,
          )
        : await this.resolver.resolveSalesDraftWithinTransaction(
            grant,
            row.sku_id,
            row.unit_id,
            trx,
          );
      const original: Original = {
        selling_price: source.selling_price,
        minimum_price: source.minimum_price,
        source: source.source,
        approval: source.approval,
        tier: source.tier,
        effective_from: source.effective_from,
        effective_to: source.effective_to,
      };
      const allowance = compareCombinedSalesAllowance(
        source.selling_price,
        target.price_override,
        row.qty,
        target.line_discount_amount,
        line.invoice_discount_allocated_amount,
        authority.configurations.map((config) => config.allowance_amount),
      );
      if (allowance.price_increase_present)
        throw new AppError(
          403,
          'FORBIDDEN',
          'Kenaikan di atas harga canonical tidak mempunyai allowance yang disahkan pada konfigurasi ini.',
        );
      if (!allowance.within_limit)
        throw new AppError(
          403,
          'FORBIDDEN',
          'Gabungan penurunan harga dan diskon melampaui allowance baris.',
        );
      const combinedDiscount = formatted(
        scaled(line.line_discount_amount, 2) + scaled(line.invoice_discount_allocated_amount, 2),
        2,
      );
      const material =
        row.selling_price !== target.price_override || row.discount_amount !== combinedDiscount;
      changed ||= material;
      const needsReason =
        material || target.price_override !== source.selling_price || combinedDiscount !== '0.00';
      if (!target.reason_code_id && (needsReason || target.note || target.attachment_ids.length))
        throw AppError.validation(
          'reason_code_id',
          'REQUIRED',
          'Setiap baris yang berubah memerlukan alasan canonical.',
        );
      const evidence = target.reason_code_id
        ? await this.evidence.readWithinTransaction(
            actor,
            {
              order_id: order.id,
              line_id: row.id,
              expected_order_version: order.version_no,
              reason_code_id: target.reason_code_id,
              note: target.note,
              attachment_ids: target.attachment_ids,
            },
            context,
            trx,
            pendingRead,
          )
        : null;
      const net = manualNetAmounts(
        target.price_override,
        source.minimum_price,
        row.qty,
        target.line_discount_amount,
        line.invoice_discount_allocated_amount,
      );
      const price_net = {
        gross_amount: net.gross_amount,
        after_line_discount_amount: net.after_line_discount_amount,
        net_amount: net.net_amount,
        minimum_amount: net.minimum_amount,
        below_floor: net.below_floor,
      };
      evaluated.push({
        line_id: row.id,
        line_no: row.line_no,
        current: row,
        original,
        proposed_price: target.price_override,
        calculation: line,
        allowance,
        price_net,
        evidence,
      });
    }
    if (!changed && !confirmation)
      throw new AppError(409, 'STATE_CONFLICT', 'Proposal tidak mengubah harga/diskon order.');
    const tax = simulateApprovedSalesDemoTotals(
      calculation.lines.map((line) => line.net_before_tax),
    );
    return freezeManualSnapshot({
      schema_version: 1,
      classification: 'SYNTHETIC_DRAFT_ONLY' as const,
      company_id: actor.companyId,
      order_id: order.id,
      order_version: order.version_no,
      order_at: order.order_at.toISOString(),
      context: { ...context },
      maker: {
        user_id: actor.userId,
        session_id: actor.sessionId,
        security_epoch: actor.securityEpoch,
      },
      authority,
      calculation,
      lines: evaluated,
      approval_required: evaluated.some((line) => line.price_net.below_floor),
      totals: {
        subtotal: calculation.subtotal,
        discount_total: calculation.discount_total,
        tax_total: tax.tax_total,
        fee_total: '0.00',
        grand_total: tax.rounded_payable_example,
        rounding_adjustment: tax.rounding_difference_example,
        lines: tax.lines,
      },
      profile: { ...approvedSalesDemoProfile, writer_decision: salesDraftDecision },
      usable_for_sale: false as const,
      final_authorized_price: null,
    });
  }
  // Port internal: menerima grant transaksi dan ID canonical, bukan harga/snapshot caller.
  async reevaluateAppliedForConfirmation(
    trx: Trx,
    confirmation: SalesConfirmGrant,
    proposalId: string,
  ) {
    const state = readSalesConfirmGrant(confirmation, trx),
      row = await this.proposal(trx, state.actor, proposalId);
    const application = (
      await sql<{
        order_version_after: number;
      }>`SELECT a.order_version_after FROM sales_manual_price_applications a
      JOIN sales_orders o ON o.company_id=a.company_id AND o.id=a.sales_order_id
      WHERE a.company_id=${state.actor.companyId} AND a.proposal_id=${row.id} AND a.sales_order_id=${state.orderId}::uuid
      AND o.version_no=a.order_version_after AND a.order_version_before=${row.order_version} AND a.snapshot_hash=${row.snapshot_hash} FOR SHARE OF a,o`.execute(
        trx,
      )
    ).rows[0];
    if (!application || row.sales_order_id !== state.orderId)
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'Penerapan harga tidak terikat versi order sekarang.',
      );
    if (
      row.created_by !== state.actor.userId ||
      row.maker_session_id !== state.actor.sessionId ||
      row.maker_security_epoch !== state.actor.securityEpoch
    )
      throw new AppError(
        403,
        'FORBIDDEN',
        'Konfirmasi harga manual memerlukan maker dan sesi yang terikat pada pengajuan.',
      );
    const context = this.context(row);
    if (manualProposalHash(context) !== manualProposalHash(state.context))
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Konteks penerapan harga berbeda.');
    const snapshot = await this.evaluate(
      trx,
      state.actor,
      { ...row.input_json, expected_order_version: application.order_version_after },
      context,
      confirmation,
    );
    return { proposal: row, snapshot };
  }
  async reevaluatePending(
    trx: Trx,
    row: SalesManualProposalRow,
    attemptId: string,
    pendingVersion: number,
    requestId: string,
  ) {
    const maker = this.maker(row, requestId),
      context = this.context(row);
    const permit = await bindSalesPendingRead(trx, row.company_id, attemptId);
    const confirmation = await authorizeSalesConfirm(
      trx,
      maker,
      this.pricing.access,
      this.runtime,
      context,
      row.sales_order_id,
    );
    const snapshot = await this.evaluate(
      trx,
      maker,
      { ...row.input_json, expected_order_version: pendingVersion },
      context,
      confirmation,
      permit,
    );
    if (
      manualProposalHash(manualConfirmMaterial(snapshot)) !==
      manualProposalHash(manualConfirmMaterial(row.snapshot_json))
    )
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'Harga, alasan, limit atau bukti berubah sejak proposal; kembalikan untuk revisi.',
      );
    return { snapshot, confirmation };
  }
  async fresh(trx: Trx, row: SalesManualProposalRow, requestId: string) {
    const snapshot = await this.evaluateWithinTransaction(
      trx,
      this.maker(row, requestId),
      row.input_json,
      this.context(row),
    );
    if (manualProposalHash(snapshot) !== row.snapshot_hash)
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'Sumber, alasan, konfigurasi atau snapshot berubah; buat proposal baru.',
      );
    return snapshot;
  }
  async prepare(actor: ActorContext, key: string, raw: unknown, context: SalesPosContext) {
    const input = salesManualPriceInput.parse(raw);
    return this.transaction(async (trx) => {
      await authorizeSalesManualPosOperation(
        trx,
        actor,
        this.pricing.access,
        this.runtime,
        context,
        'PRICE_OVERRIDE',
      );
      await this.lockOrder(trx, actor, input.order_id);
      await authorizeSalesDraftGrant(
        trx,
        actor,
        this.pricing.access,
        this.runtime,
        context,
        input.order_id,
        true,
      );
      const claim = await this.pricing.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'sales.manual_price.prepare',
        key,
        requestHash: this.pricing.idempotency.requestHash({
          actor: actor.userId,
          session: actor.sessionId,
          epoch: actor.securityEpoch,
          input,
          context,
        }),
      });
      if (claim.replay)
        return claim.responseJson as unknown as ReturnType<SalesManualPriceService['safe']>;
      const snapshot = await this.evaluateWithinTransaction(trx, actor, input, context),
        id = randomUUID(),
        hash = manualProposalHash(snapshot);
      await sql`INSERT INTO sales_manual_price_proposals(id,company_id,sales_order_id,order_version,branch_id,warehouse_id,counter_id,
        maker_session_id,maker_security_epoch,input_json,snapshot_json,snapshot_hash,created_by)
        VALUES(${id},${actor.companyId},${input.order_id},${snapshot.order_version},${context.branch_id},${context.warehouse_id},${context.counter_id},
        ${actor.sessionId},${actor.securityEpoch},${JSON.stringify(input)}::jsonb,${JSON.stringify(snapshot)}::jsonb,${hash},${actor.userId})`.execute(
        trx,
      );
      const row = await this.proposal(trx, actor, id),
        result = this.safe(row);
      await this.pricing.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'sales.manual_price.prepared',
        entityType: SALES_MANUAL_SUBJECT,
        entityId: id,
        branchId: context.branch_id,
        requestId: actor.requestId,
        after: {
          order_id: input.order_id,
          order_version: snapshot.order_version,
          snapshot_hash: hash,
          approval_required: snapshot.approval_required,
        },
      });
      await this.pricing.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: SALES_MANUAL_SUBJECT,
        aggregateId: id,
        eventType: 'sales.manual_price.prepared',
        requestId: actor.requestId,
        payload: {
          order_id: input.order_id,
          order_version: snapshot.order_version,
          approval_required: snapshot.approval_required,
        },
      });
      await this.pricing.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: json(result),
        resourceType: SALES_MANUAL_SUBJECT,
        resourceId: id,
      });
      return result;
    });
  }
  async requestApproval(
    actor: ActorContext,
    key: string,
    id: string,
    requests: ApprovalRequestService,
  ) {
    return this.transaction(async (trx) => {
      const row = await this.proposal(trx, actor, id);
      if (row.created_by !== actor.userId || row.maker_session_id !== actor.sessionId)
        throw new AppError(403, 'FORBIDDEN', 'Maker dan sesi proposal yang sama diperlukan.');
      await this.lockOrder(trx, actor, row.sales_order_id);
      const current = await this.fresh(trx, row, actor.requestId);
      if (!current.approval_required)
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Proposal ini tidak memerlukan approval bawah minimum.',
        );
      return requests.createWithinTransaction(trx, actor, key, {
        subjectType: SALES_MANUAL_SUBJECT,
        subjectId: row.id,
        actionCode: SALES_MANUAL_ACTION,
        expectedSubjectVersion: row.order_version,
        payloadSchemaVersion: 1,
        proposedPayload: {
          proposal_id: row.id,
          snapshot_hash: row.snapshot_hash,
          snapshot: json(row.snapshot_json),
        },
      });
    });
  }
  async writeApplied(
    trx: Trx,
    actor: ActorContext,
    proposalId: string,
    approval: { request_id: string; action_id: string } | null,
  ) {
    // Port menerima hanya ID; snapshot/nominal dari caller tidak menjadi otoritas.
    const row = await this.proposal(trx, actor, proposalId),
      context = this.context(row);
    await authorizeSalesManualPosOperation(
      trx,
      actor,
      this.pricing.access,
      this.runtime,
      context,
      approval ? 'BELOW_MINIMUM_APPROVE' : 'PRICE_OVERRIDE',
    );
    await this.lockOrder(trx, actor, row.sales_order_id);
    if (
      !approval &&
      (row.created_by !== actor.userId ||
        row.maker_session_id !== actor.sessionId ||
        row.maker_security_epoch !== actor.securityEpoch)
    )
      throw new AppError(403, 'FORBIDDEN', 'Maker/sesi proposal yang sama diperlukan.');
    const snapshot = await this.fresh(trx, row, actor.requestId);
    if (snapshot.approval_required && !approval)
      throw new AppError(
        409,
        'APPROVAL_REQUIRED',
        'Harga setelah diskon di bawah minimum memerlukan checker independen F0-B.',
      );
    if (!snapshot.approval_required && approval)
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Approval khusus tidak dapat dipakai pada proposal berbeda.',
      );
    const version = snapshot.order_version + 1;
    for (let i = 0; i < snapshot.lines.length; i++) {
      const line = snapshot.lines[i]!,
        tax = snapshot.totals.lines[i]!;
      const discount = formatted(
        scaled(line.calculation.line_discount_amount, 2) +
          scaled(line.calculation.invoice_discount_allocated_amount, 2),
        2,
      );
      await sql`UPDATE sales_order_items SET list_price=${line.original.selling_price},selling_price=${line.proposed_price},
        minimum_price_snapshot=${line.original.minimum_price},discount_amount=${discount},tax_amount=${tax.tax_amount},line_total=${tax.line_total}
        WHERE company_id=${row.company_id} AND sales_order_id=${row.sales_order_id} AND id=${line.line_id}`.execute(
        trx,
      );
    }
    const result =
      await sql`UPDATE sales_orders SET subtotal=${snapshot.totals.subtotal},discount_total=${snapshot.totals.discount_total},tax_total=${snapshot.totals.tax_total},
      fee_total='0.00',grand_total=${snapshot.totals.grand_total},rounding_adjustment=${snapshot.totals.rounding_adjustment},version_no=${version},updated_at=now(),updated_by=${actor.userId}
      WHERE company_id=${row.company_id} AND id=${row.sales_order_id} AND version_no=${row.order_version}`.execute(
        trx,
      );
    if (result.numAffectedRows !== 1n)
      throw new AppError(409, 'VERSION_CONFLICT', 'Order berubah saat penerapan.');
    const receipt = {
      proposal_id: row.id,
      order_id: row.sales_order_id,
      version_no: version,
      manual_price_applied: true,
      approval_request_id: approval?.request_id ?? null,
      grand_total: snapshot.totals.grand_total,
      discount_total: snapshot.totals.discount_total,
      usable_for_sale: false as const,
      final_authorized_price: null,
    };
    await sql`INSERT INTO sales_manual_price_applications(id,company_id,proposal_id,sales_order_id,order_version_before,order_version_after,
      snapshot_hash,approval_request_id,approval_action_id,result_json,applied_by) VALUES(${randomUUID()},${row.company_id},${row.id},${row.sales_order_id},
      ${row.order_version},${version},${row.snapshot_hash},${approval?.request_id ?? null},${approval?.action_id ?? null},${JSON.stringify(receipt)}::jsonb,${actor.userId})`.execute(
      trx,
    );
    return receipt;
  }
  async apply(actor: ActorContext, key: string, id: string) {
    return this.transaction(async (trx) => {
      const row = await this.proposal(trx, actor, id),
        context = this.context(row);
      if (
        row.created_by !== actor.userId ||
        row.maker_session_id !== actor.sessionId ||
        row.maker_security_epoch !== actor.securityEpoch
      )
        throw new AppError(403, 'FORBIDDEN', 'Maker dan sesi proposal yang sama diperlukan.');
      await authorizeSalesManualPosOperation(
        trx,
        actor,
        this.pricing.access,
        this.runtime,
        context,
        'PRICE_OVERRIDE',
      );
      await this.lockOrder(trx, actor, row.sales_order_id);
      await authorizeSalesDraftGrant(
        trx,
        actor,
        this.pricing.access,
        this.runtime,
        context,
        row.sales_order_id,
        true,
      );
      const claim = await this.pricing.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'sales.manual_price.apply',
        key,
        requestHash: this.pricing.idempotency.requestHash({
          proposal: row.id,
          actor: actor.userId,
          session: actor.sessionId,
          epoch: actor.securityEpoch,
        }),
      });
      if (claim.replay)
        return claim.responseJson as unknown as Awaited<
          ReturnType<SalesManualPriceService['writeApplied']>
        >;
      const receipt = await this.writeApplied(trx, actor, row.id, null);
      await this.pricing.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: SALES_MANUAL_ACTION,
        entityType: SALES_MANUAL_SUBJECT,
        entityId: row.id,
        branchId: row.branch_id,
        requestId: actor.requestId,
        after: json(receipt),
      });
      await this.pricing.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'sales_order',
        aggregateId: row.sales_order_id,
        eventType: 'sales.manual_price.applied',
        requestId: actor.requestId,
        payload: json(receipt) as Record<string, JsonValue>,
      });
      await this.pricing.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: json(receipt),
        resourceType: SALES_MANUAL_SUBJECT,
        resourceId: row.id,
      });
      return receipt;
    });
  }
}
