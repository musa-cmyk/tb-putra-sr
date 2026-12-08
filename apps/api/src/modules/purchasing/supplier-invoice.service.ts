import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { GoodsReceiptService } from './goods-receipt.service.js';
import {
  PurchasingKernel,
  conflict,
  json,
  type PurchasingRecord,
  type PurchasingTransaction,
} from './purchasing-kernel.service.js';
import {
  add,
  assertReversible,
  decimal,
  exactProduct,
  scaled,
  subtract,
} from './purchasing-quantity.js';
import type { invoiceSchema } from './purchasing.schemas.js';

export const INVOICE_SUBJECT = 'payable.supplier_invoice';
export const INVOICE_POST = 'payable.invoice.post';
export type InvoiceRow = {
  id: string;
  company_id: string;
  branch_id: string;
  supplier_id: string;
  supplier_invoice_no: string;
  invoice_date: string;
  due_date: string;
  status: string;
  match_status: string;
  original_amount: string;
  version_no: number;
  approval_request_id: string | null;
  approval_status: string | null;
  created_by: string;
  supplier_name: string;
};

@Injectable()
export class SupplierInvoiceService {
  constructor(
    readonly kernel: PurchasingKernel,
    private readonly receipts: GoodsReceiptService,
    private readonly requests: ApprovalRequestService,
  ) {}
  async detail(actor: ActorContext, id: string): Promise<PurchasingRecord> {
    return this.kernel.db.transaction().execute(async (trx) => {
      const result =
        await sql<PurchasingRecord>`SELECT * FROM supplier_invoices WHERE company_id=${actor.companyId} AND id=${id}`.execute(
          trx,
        );
      const row = result.rows[0];
      if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Supplier invoice not found');
      await this.kernel.authorize(trx, actor, 'payable.invoice.read');
      const contexts = await sql<{
        branch_id: string;
        warehouse_id: string;
      }>`SELECT DISTINCT r.branch_id,r.warehouse_id FROM supplier_invoice_items i JOIN goods_receipt_items l ON l.company_id=i.company_id AND l.id=i.goods_receipt_item_id JOIN goods_receipts r ON r.company_id=l.company_id AND r.id=l.goods_receipt_id WHERE i.company_id=${actor.companyId} AND i.supplier_invoice_id=${id}`.execute(
        trx,
      );
      if (
        !contexts.rows.length ||
        contexts.rows.some((context) => context.branch_id !== row.branch_id)
      )
        conflict('Invoice receiving context lineage is invalid');
      for (const context of contexts.rows)
        await this.kernel.authorize(
          trx,
          actor,
          'payable.invoice.read',
          context.branch_id,
          context.warehouse_id,
        );
      const lines =
        await sql<PurchasingRecord>`SELECT * FROM supplier_invoice_items WHERE company_id=${actor.companyId} AND supplier_invoice_id=${id} ORDER BY line_no`.execute(
          trx,
        );
      return json({
        ...row,
        lines: lines.rows,
        payable_balance: (
          await sql<{
            b: string;
          }>`SELECT coalesce(sum(amount_delta),0)::text b FROM payable_ledger WHERE company_id=${actor.companyId} AND supplier_invoice_id=${id}`.execute(
            trx,
          )
        ).rows[0]!.b,
        approval_status: row.approval_request_id
          ? ((
              await sql<{
                status: string;
              }>`SELECT status FROM approval_requests WHERE company_id=${actor.companyId} AND id=${row.approval_request_id}`.execute(
                trx,
              )
            ).rows[0]?.status ?? null)
          : null,
        finance_dependency: 'AVAILABLE',
      }) as PurchasingRecord;
    });
  }
  async create(
    actor: ActorContext,
    key: string,
    input: z.infer<typeof invoiceSchema>,
  ): Promise<PurchasingRecord> {
    return this.kernel.command(
      actor,
      'payable.invoice.create',
      key,
      'invoice.create',
      input,
      async (trx) => {
        // Re-evaluate every linked context before idempotent replay as well as
        // before a fresh reservation. Branch-only checks miss warehouse DENY.
        const contexts = await sql<{
          branch_id: string;
          warehouse_id: string;
        }>`SELECT DISTINCT r.branch_id,r.warehouse_id
          FROM goods_receipt_items l JOIN goods_receipts r ON r.company_id=l.company_id AND r.id=l.goods_receipt_id
          WHERE l.company_id=${actor.companyId} AND l.id=ANY(${input.lines.map((line) => line.goods_receipt_item_id)}::uuid[])`.execute(
          trx,
        );
        if (
          !contexts.rows.length ||
          contexts.rows.some((context) => context.branch_id !== input.branch_id)
        )
          conflict('Invoice receiving context lineage is invalid');
        for (const context of contexts.rows)
          await this.kernel.authorize(
            trx,
            actor,
            'payable.invoice.create',
            context.branch_id,
            context.warehouse_id,
          );
      },
      async (trx) => {
        if (!input.lines.length) conflict('Invoice requires receipt lines');
        if (input.due_date < input.invoice_date) conflict('Invoice due date precedes invoice date');
        const id = randomUUID();
        let amount = '0.00',
          matched = true;
        const items: PurchasingRecord[] = [];
        const facts: PurchasingRecord[] = [];
        const seen = new Set<string>();
        // All invoice reservations and physical corrections serialize with canonical
        // receiving locks. Never count an old immutable draft twice as new capacity.
        const origins = await sql<{
          id: string;
        }>`SELECT DISTINCT r.id,r.purchase_order_id FROM goods_receipt_items l JOIN goods_receipts r ON r.company_id=l.company_id AND r.id=l.goods_receipt_id WHERE l.company_id=${actor.companyId} AND l.id=ANY(${input.lines.map((line) => line.goods_receipt_item_id)}::uuid[]) ORDER BY r.purchase_order_id NULLS FIRST,r.id`.execute(
          trx,
        );
        for (const origin of origins.rows)
          await this.receipts.lockReceiving(
            trx,
            actor,
            await this.receipts.row(trx, actor, origin.id),
          );
        await this.lockDraftOrganizations(trx, actor, input);
        for (const [index, item] of input.lines.entries()) {
          if (seen.has(item.goods_receipt_item_id)) conflict('Duplicate invoice receipt line');
          seen.add(item.goods_receipt_item_id);
          const result = await sql<{
            goods_receipt_id: string;
          }>`SELECT goods_receipt_id FROM goods_receipt_items WHERE company_id=${actor.companyId} AND id=${item.goods_receipt_item_id}`.execute(
            trx,
          );
          if (!result.rows[0]) conflict('Invoice receipt line not found');
          const receipt = await this.receipts.row(trx, actor, result.rows[0].goods_receipt_id);
          if (
            receipt.status !== 'POSTED' ||
            receipt.supplier_id !== input.supplier_id ||
            receipt.branch_id !== input.branch_id ||
            receipt.purchase_order_id !== input.purchase_order_id
          )
            conflict('Invoice supplier/PO/GR lineage is invalid');
          await this.kernel.authorize(
            trx,
            actor,
            'payable.invoice.create',
            receipt.branch_id,
            receipt.warehouse_id,
          );
          const line = (await this.receipts.lines(trx, actor, receipt.id)).find(
            (row) => row.id === item.goods_receipt_item_id,
          )!;
          const prior = (
            await sql<{
              qty: string;
            }>`SELECT (coalesce(sum(qty_base),0)-coalesce((SELECT sum(p.offset_qty_base) FROM purchase_return_items p JOIN purchase_returns r ON r.company_id=p.company_id AND r.id=p.purchase_return_id WHERE p.company_id=${actor.companyId} AND p.goods_receipt_item_id=${line.id} AND r.status='DISPATCHED'),0))::text AS qty FROM supplier_invoice_items WHERE company_id=${actor.companyId} AND goods_receipt_item_id=${line.id}`.execute(
              trx,
            )
          ).rows[0]!.qty;
          const available = subtract(await this.receipts.remaining(trx, actor, line), prior);
          const quantity = decimal(item.qty_base, 4, true);
          assertReversible(quantity, available);
          const price = decimal(item.unit_price, 2),
            tax = decimal(item.tax_amount, 2);
          if (scaled(tax, 2) > 0n) {
            const config = await this.kernel.config(trx, actor, receipt.branch_id, 'TAX');
            if (
              !config ||
              typeof config !== 'object' ||
              Array.isArray(config) ||
              config.mode !== 'EXPLICIT_AMOUNT'
            )
              conflict('Configured tax matching is required before nonzero-tax invoice matching');
          }
          const total = add(exactProduct(quantity, 4, price, 2, 2), tax, 2);
          amount = add(amount, total, 2);
          let variance: string | null = null,
            commercialVerified = false;
          let commercial: PurchasingRecord = {};
          if (line.purchase_order_item_id) {
            const row = (
              await sql<{
                qty: string;
                qty_base: string;
                unit_price: string;
                discount_amount: string;
                tax_amount: string;
              }>`SELECT qty::text,qty_base::text,unit_price::text,discount_amount::text,tax_amount::text FROM purchase_order_items WHERE company_id=${actor.companyId} AND id=${line.purchase_order_item_id}`.execute(
                trx,
              )
            ).rows[0]!;
            const gross = scaled(exactProduct(row.qty, 4, row.unit_price, 2, 2), 2),
              base = scaled(row.qty_base, 4),
              q = scaled(quantity, 4);
            const netNumerator = (gross - scaled(row.discount_amount, 2)) * q,
              taxNumerator = scaled(row.tax_amount, 2) * q;
            commercial = json({
              ...row,
              verification: 'ROUNDING_CONFIG_REQUIRED',
            }) as PurchasingRecord;
            if (netNumerator % base === 0n && taxNumerator % base === 0n) {
              const net = netNumerator / base,
                expectedTax = taxNumerator / base;
              const asMoney = (cents: bigint) =>
                `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
              const expected = asMoney(net + expectedTax);
              variance = subtract(total, expected, 2);
              commercialVerified =
                scaled(exactProduct(quantity, 4, price, 2, 2), 2) === net &&
                scaled(tax, 2) === expectedTax;
              commercial = json({
                ...row,
                expected_net_amount: asMoney(net),
                expected_tax_amount: asMoney(expectedTax),
                verification: commercialVerified ? 'VERIFIED' : 'COMMERCIAL_MISMATCH',
              }) as PurchasingRecord;
            }
          }
          if (!commercialVerified) matched = false;
          facts.push({
            goods_receipt_id: receipt.id,
            goods_receipt_item_id: line.id,
            purchase_order_item_id: line.purchase_order_item_id,
            net_receivable_qty_base: available,
            prior_invoiced_qty_base: prior,
            commercial_verified: commercialVerified,
            commercial_snapshot: commercial,
            match_variance_amount: variance,
          });
          items.push({
            id: randomUUID(),
            line_no: index + 1,
            goods_receipt_item_id: line.id,
            sku_id: line.sku_id,
            description: item.description,
            qty_base: quantity,
            unit_price: price,
            tax_amount: tax,
            line_total: total,
            match_variance_amount: variance ?? '0.00',
          });
        }
        await sql`INSERT INTO supplier_invoices(id,company_id,branch_id,supplier_id,purchase_order_id,supplier_invoice_no,invoice_date,due_date,match_status,original_amount,match_facts_json,created_by)
      VALUES(${id},${actor.companyId},${input.branch_id},${input.supplier_id},${input.purchase_order_id},${input.supplier_invoice_no},${input.invoice_date},${input.due_date},${matched ? 'MATCHED' : 'MISMATCH'},${amount},${JSON.stringify(facts)}::jsonb,${actor.userId})`.execute(
          trx,
        );
        for (const item of items)
          await sql`INSERT INTO supplier_invoice_items(id,company_id,supplier_invoice_id,line_no,goods_receipt_item_id,sku_id,description,qty_base,unit_price,tax_amount,line_total,match_variance_amount)
      VALUES(${item.id},${actor.companyId},${id},${item.line_no},${item.goods_receipt_item_id},${item.sku_id},${item.description},${item.qty_base},${item.unit_price},${item.tax_amount},${item.line_total},${item.match_variance_amount})`.execute(
            trx,
          );
        const result = {
          id,
          version_no: 1,
          supplier_id: input.supplier_id,
          purchase_order_id: input.purchase_order_id,
          branch_id: input.branch_id,
          supplier_invoice_no: input.supplier_invoice_no,
          invoice_date: input.invoice_date,
          due_date: input.due_date,
          status: 'DRAFT',
          match_status: matched ? 'MATCHED' : 'MISMATCH',
          original_amount: amount,
          match_facts_json: facts,
          lines: items,
          finance_dependency: 'AVAILABLE',
        };
        await this.kernel.evidence(
          trx,
          actor,
          'supplier_invoice',
          id,
          'payable.invoice.drafted',
          result,
          input.branch_id,
        );
        return result;
      },
    );
  }
  private async lockDraftOrganizations(
    trx: PurchasingTransaction,
    actor: ActorContext,
    input: z.infer<typeof invoiceSchema>,
  ): Promise<void> {
    // A historical GR is immutable, but reserving its quantity in a NEW invoice
    // is new master usage. Replay/detail keep current authority without this gate.
    // Receiving locks precede these parent locks; NOWAIT avoids a reverse wait
    // with organization deactivation. The command owns the transaction/rollback.
    const contexts = await sql<{
      branch_id: string;
      warehouse_id: string;
    }>`SELECT DISTINCT r.branch_id,r.warehouse_id
      FROM goods_receipt_items l JOIN goods_receipts r ON r.company_id=l.company_id AND r.id=l.goods_receipt_id
      WHERE l.company_id=${actor.companyId} AND l.id=ANY(${input.lines.map((line) => line.goods_receipt_item_id)}::uuid[])
      ORDER BY r.warehouse_id`.execute(trx);
    if (!contexts.rows.length) conflict('Invoice receiving context lineage is invalid');
    for (const context of contexts.rows) {
      let parent: { branch_id: string } | undefined;
      try {
        parent = (
          await sql<{
            branch_id: string;
          }>`SELECT w.branch_id FROM warehouses w JOIN branches b ON b.company_id=w.company_id AND b.id=w.branch_id
            WHERE w.company_id=${actor.companyId} AND w.id=${context.warehouse_id}
            AND w.active AND w.deleted_at IS NULL AND b.active AND b.deleted_at IS NULL
            FOR SHARE OF w,b NOWAIT`.execute(trx)
        ).rows[0];
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === '55P03')
          throw new AppError(409, 'STATE_CONFLICT', 'Invoice organization is being changed', false);
        throw error;
      }
      if (!parent) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Active warehouse not found');
      if (parent.branch_id !== context.branch_id || context.branch_id !== input.branch_id)
        conflict('Invoice receiving context lineage is invalid');
      await this.kernel.authorize(
        trx,
        actor,
        'payable.invoice.create',
        context.branch_id,
        context.warehouse_id,
      );
    }
  }
  async invoiceRow(
    trx: PurchasingTransaction,
    companyId: string,
    id: string,
    lock = false,
  ): Promise<InvoiceRow> {
    const row = (
      await sql<InvoiceRow>`SELECT i.id,i.company_id,i.branch_id,i.supplier_id,i.supplier_invoice_no,
          i.invoice_date::text,i.due_date::text,i.status,i.match_status,i.original_amount::text,i.version_no,
          i.approval_request_id,a.status approval_status,i.created_by,s.name supplier_name
        FROM supplier_invoices i JOIN suppliers s ON s.company_id=i.company_id AND s.id=i.supplier_id
        LEFT JOIN approval_requests a ON a.company_id=i.company_id AND a.id=i.approval_request_id
        WHERE i.company_id=${companyId} AND i.id=${id}::uuid ${lock ? sql`FOR UPDATE OF i` : sql``}`.execute(
        trx,
      )
    ).rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Supplier invoice not found');
    return row;
  }

  private async contexts(trx: PurchasingTransaction, actor: ActorContext, id: string) {
    return (
      await sql<{
        branch_id: string;
        warehouse_id: string;
      }>`SELECT DISTINCT r.branch_id,r.warehouse_id FROM supplier_invoice_items i JOIN goods_receipt_items l ON l.company_id=i.company_id AND l.id=i.goods_receipt_item_id JOIN goods_receipts r ON r.company_id=l.company_id AND r.id=l.goods_receipt_id WHERE i.company_id=${actor.companyId} AND i.supplier_invoice_id=${id}`.execute(
        trx,
      )
    ).rows;
  }

  /** What the Pemeriksa approves: the invoice and its match facts, fixed at request time. */
  async canonical(trx: PurchasingTransaction, row: InvoiceRow): Promise<PurchasingRecord> {
    const facts = (
      await sql<{
        f: unknown;
      }>`SELECT match_facts_json f FROM supplier_invoices WHERE company_id=${row.company_id} AND id=${row.id}::uuid`.execute(
        trx,
      )
    ).rows[0]!.f as PurchasingRecord[];
    return json({
      supplier_invoice_id: row.id,
      supplier: row.supplier_name,
      supplier_invoice_no: row.supplier_invoice_no,
      invoice_date: row.invoice_date,
      due_date: row.due_date,
      original_amount: row.original_amount,
      match_status: row.match_status,
      variance: facts.map((f) => ({
        goods_receipt_item_id: f.goods_receipt_item_id,
        commercial_verified: f.commercial_verified,
        match_variance_amount: f.match_variance_amount,
      })),
    }) as PurchasingRecord;
  }

  async describe(trx: PurchasingTransaction, row: InvoiceRow): Promise<PurchasingRecord> {
    const c = (await this.canonical(trx, row)) as {
      variance: { match_variance_amount: string | null }[];
    };
    const diff = c.variance
      .map((v) => v.match_variance_amount)
      .filter((v): v is string => v !== null && scaled(v, 2) !== 0n);
    return json({
      ringkasan: `Tagihan supplier ${row.supplier_name} no. ${row.supplier_invoice_no} Rp ${row.original_amount} tidak cocok dengan PO/penerimaan barang${diff.length ? ` (selisih ${diff.map((d) => `Rp ${d}`).join(', ')})` : ' (harga belum bisa diperiksa)'}.`,
      supplier: row.supplier_name,
      nomor_tagihan: row.supplier_invoice_no,
      nilai: row.original_amount,
      jatuh_tempo: row.due_date,
      jika_disetujui:
        'Tagihan dibukukan menjadi hutang ke supplier sebesar nilai tagihan. Stok tidak berubah.',
    }) as PurchasingRecord;
  }

  /** AP-01: the invoice becomes a payable (one INVOICE entry); stock never changes. */
  async postPayable(
    trx: PurchasingTransaction,
    actor: ActorContext,
    row: InvoiceRow,
  ): Promise<PurchasingRecord> {
    const at = (
      await sql<{ at: Date }>`SELECT clock_timestamp() AS "at"`.execute(trx)
    ).rows[0]!.at.toISOString();
    const posting = randomUUID();
    await sql`INSERT INTO payable_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,supplier_id,
        supplier_invoice_id,entry_type,amount_delta,due_date,reference_type,reference_id)
      VALUES(${randomUUID()},${row.company_id},${posting},1,${at}::timestamptz,${actor.userId},${row.supplier_id}::uuid,
        ${row.id}::uuid,'INVOICE',${row.original_amount}::numeric,${row.due_date}::date,'supplier_invoice',${row.id}::uuid)`.execute(
      trx,
    );
    await sql`UPDATE supplier_invoices SET status='POSTED',version_no=version_no+1,paid_amount_cache=0,
        remaining_amount_cache=original_amount,payable_posting_id=${posting}::uuid,posted_at=${at}::timestamptz,
        posted_by=${actor.userId}::uuid,post_txid=txid_current()
      WHERE company_id=${row.company_id} AND id=${row.id}::uuid`.execute(trx);
    const result = {
      id: row.id,
      version_no: row.version_no + 1,
      status: 'POSTED',
      match_status: row.match_status,
      supplier_id: row.supplier_id,
      supplier_invoice_no: row.supplier_invoice_no,
      original_amount: row.original_amount,
      remaining_amount_cache: row.original_amount,
      payable_posting_id: posting,
      posted_at: at,
      approval_request_id: row.approval_request_id,
    };
    await this.kernel.evidence(
      trx,
      actor,
      'supplier_invoice',
      row.id,
      'supplier.invoice.posted',
      json(result),
      row.branch_id,
    );
    return json(result) as PurchasingRecord;
  }

  /** F0-B activation after the Pemeriksa approved a mismatched invoice. */
  async activate(trx: PurchasingTransaction, actor: ActorContext, id: string) {
    const row = await this.invoiceRow(trx, actor.companyId, id, true);
    if (row.status !== 'PENDING_APPROVAL') conflict('Supplier invoice is not waiting for approval');
    return this.postPayable(trx, actor, row);
  }

  async lock(trx: PurchasingTransaction, companyId: string, id: string) {
    await this.invoiceRow(trx, companyId, id, true);
  }

  /**
   * CMD-09: a matched draft is posted at once; a mismatched draft goes to the Pemeriksa (F0-B)
   * and is posted when approved (BR-08.07; BR-08.12 tolerance pending: every mismatch).
   */
  async post(
    actor: ActorContext,
    id: string,
    key: string,
    expectedVersion: number,
  ): Promise<PurchasingRecord> {
    return this.kernel.command(
      actor,
      INVOICE_POST,
      key,
      'invoice.post',
      { id, expectedVersion },
      async (trx) => {
        await this.invoiceRow(trx, actor.companyId, id);
        const contexts = await this.contexts(trx, actor, id);
        if (!contexts.length) conflict('Invoice receiving context lineage is invalid');
        for (const context of contexts)
          await this.kernel.authorize(
            trx,
            actor,
            INVOICE_POST,
            context.branch_id,
            context.warehouse_id,
          );
      },
      async (trx) => {
        let row = await this.invoiceRow(trx, actor.companyId, id, true);
        if (row.version_no !== expectedVersion)
          throw new AppError(409, 'VERSION_CONFLICT', 'Supplier invoice version changed');
        // An approval that ended without approving returns the invoice to draft first.
        if (
          row.status === 'PENDING_APPROVAL' &&
          ['REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED'].includes(row.approval_status ?? '')
        ) {
          await sql`UPDATE supplier_invoices SET status='DRAFT',version_no=version_no+1
            WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(trx);
          row = await this.invoiceRow(trx, actor.companyId, id, true);
        }
        if (row.status === 'POSTED') conflict('Supplier invoice is already posted');
        if (row.status === 'PENDING_APPROVAL')
          conflict('Supplier invoice is waiting for the Pemeriksa');
        if (row.match_status === 'MATCHED') return this.postPayable(trx, actor, row);
        const approval = await this.requests.createWithinTransaction(
          trx,
          actor,
          `supplier-invoice:${id}:${row.version_no}`,
          {
            subjectType: INVOICE_SUBJECT,
            subjectId: id,
            actionCode: INVOICE_POST,
            proposedPayload: json(await this.canonical(trx, row)),
            payloadSchemaVersion: 1,
            expectedSubjectVersion: row.version_no,
          },
        );
        await sql`UPDATE supplier_invoices SET status='PENDING_APPROVAL',approval_request_id=${approval.id}::uuid
          WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(trx);
        const result = {
          id,
          version_no: row.version_no,
          status: 'PENDING_APPROVAL',
          match_status: row.match_status,
          supplier_id: row.supplier_id,
          supplier_invoice_no: row.supplier_invoice_no,
          original_amount: row.original_amount,
          approval: { id: approval.id, document_no: approval.document_no, status: approval.status },
        };
        await this.kernel.evidence(
          trx,
          actor,
          'supplier_invoice',
          id,
          'supplier.invoice.approval_requested',
          json(result),
          row.branch_id,
        );
        return json(result) as PurchasingRecord;
      },
    );
  }
}

// Transaction-only integration port for a future canonical Purchase Return
// service. It accepts an already-posted physical issue, never settlement facts.
@Injectable()
export class PurchaseReturnPhysicalPort {
  private readonly prepared = new WeakMap<PurchasingTransaction, Set<string>>();
  constructor(private readonly receipts: GoodsReceiptService) {}
  async prepare(
    trx: PurchasingTransaction,
    actor: ActorContext,
    input: { goodsReceiptItemId: string; sourceDocumentId: string; quantityBase: string },
  ): Promise<void> {
    const origin = await sql<{
      goods_receipt_id: string;
    }>`SELECT goods_receipt_id FROM goods_receipt_items WHERE company_id=${actor.companyId} AND id=${input.goodsReceiptItemId}`.execute(
      trx,
    );
    if (!origin.rows[0]) conflict('Return source line is unavailable');
    const preview = await this.receipts.row(trx, actor, origin.rows[0].goods_receipt_id);
    if (preview.purchase_order_id)
      await this.receipts.orders.row(trx, actor, preview.purchase_order_id, true);
    const receipt = await this.receipts.row(trx, actor, preview.id, true);
    if (receipt.status !== 'POSTED') conflict('Physical return requires posted receipt');
    const line = (await this.receipts.lines(trx, actor, receipt.id)).find(
      (row) => row.id === input.goodsReceiptItemId,
    )!;
    await this.receipts.validateLocation(trx, actor, receipt, line);
    if (line.batch_no || line.expiry_date)
      throw new AppError(
        409,
        'DEPENDENCY_UNAVAILABLE',
        'Canonical batch/expiry stock allocation is required for physical return',
      );
    const freeze =
      await sql`SELECT id FROM stock_opnames WHERE company_id=${actor.companyId} AND warehouse_id=${receipt.warehouse_id} AND freeze_movement AND status IN ('DRAFT','COUNTING','REVIEW','PENDING_APPROVAL','APPROVED') LIMIT 1`.execute(
        trx,
      );
    if (freeze.rows.length) conflict('Receipt warehouse movement is frozen by stock opname');
    const prior = await sql<{
      quantity_base: string;
    }>`SELECT quantity_base::text FROM purchase_return_physical_evidence WHERE company_id=${actor.companyId} AND goods_receipt_item_id=${line.id} AND source_document_id=${input.sourceDocumentId}`.execute(
      trx,
    );
    if (prior.rows[0]) {
      if (scaled(prior.rows[0].quantity_base, 4) !== scaled(input.quantityBase, 4))
        conflict('Physical return replay conflicts');
    } else assertReversible(input.quantityBase, await this.receipts.remaining(trx, actor, line));
    const keys = this.prepared.get(trx) ?? new Set<string>();
    keys.add(
      `${actor.companyId}:${input.sourceDocumentId}:${line.id}:${decimal(input.quantityBase, 4, true)}`,
    );
    this.prepared.set(trx, keys);
  }
  async record(
    trx: PurchasingTransaction,
    actor: ActorContext,
    input: {
      goodsReceiptItemId: string;
      sourceDocumentId: string;
      inventoryPostingId: string;
      quantityBase: string;
    },
  ): Promise<void> {
    if (
      !this.prepared
        .get(trx)
        ?.has(
          `${actor.companyId}:${input.sourceDocumentId}:${input.goodsReceiptItemId}:${decimal(input.quantityBase, 4, true)}`,
        )
    )
      conflict('Prepare physical return before Inventory posting in the same transaction');
    const ids = await sql<{
      goods_receipt_id: string;
    }>`SELECT goods_receipt_id FROM goods_receipt_items WHERE company_id=${actor.companyId} AND id=${input.goodsReceiptItemId}`.execute(
      trx,
    );
    if (!ids.rows[0]) conflict('Return source receipt line is unavailable');
    const receipt = await this.receipts.row(trx, actor, ids.rows[0].goods_receipt_id, true);
    if (receipt.status !== 'POSTED') conflict('Physical return requires posted receipt');
    const line = (await this.receipts.lines(trx, actor, receipt.id)).find(
      (row) => row.id === input.goodsReceiptItemId,
    )!;
    const existing = await sql<{
      inventory_posting_id: string;
      quantity_base: string;
    }>`SELECT inventory_posting_id,quantity_base::text FROM purchase_return_physical_evidence WHERE company_id=${actor.companyId} AND source_document_id=${input.sourceDocumentId} AND goods_receipt_item_id=${line.id}`.execute(
      trx,
    );
    if (existing.rows[0]) {
      if (
        existing.rows[0].inventory_posting_id !== input.inventoryPostingId ||
        scaled(existing.rows[0].quantity_base, 4) !== scaled(input.quantityBase, 4)
      )
        conflict('Physical return evidence conflicts');
      return;
    }
    assertReversible(input.quantityBase, await this.receipts.remaining(trx, actor, line));
    const posting =
      await sql`SELECT ledger.id FROM inventory_postings p JOIN inventory_ledger ledger ON ledger.company_id=p.company_id AND ledger.inventory_posting_id=p.id WHERE p.company_id=${actor.companyId} AND p.id=${input.inventoryPostingId} AND p.posting_type='PURCHASE_RETURN' AND p.reference_type='PURCHASE_RETURN' AND p.reference_id=${input.sourceDocumentId} AND ledger.reference_line_id=${line.id} AND ledger.sku_id=${line.sku_id} AND ledger.stock_location_id=${line.stock_location_id} AND ledger.qty_delta_base=-${input.quantityBase}::numeric`.execute(
        trx,
      );
    if (posting.rows.length !== 1) conflict('Canonical physical return posting lineage is invalid');
    const id = randomUUID();
    await sql`INSERT INTO purchase_return_physical_evidence(id,company_id,goods_receipt_item_id,source_document_id,inventory_posting_id,quantity_base,created_by) VALUES(${id},${actor.companyId},${line.id},${input.sourceDocumentId},${input.inventoryPostingId},${decimal(input.quantityBase, 4, true)},${actor.userId})`.execute(
      trx,
    );
    await this.receipts.kernel.evidence(
      trx,
      actor,
      'purchase_return',
      input.sourceDocumentId,
      'purchase.return.physical_evidence_recorded',
      json({ id, ...input }),
      receipt.branch_id,
    );
  }
}
