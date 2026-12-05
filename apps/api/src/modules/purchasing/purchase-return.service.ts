import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { InventoryPostingService } from '../inventory/inventory-posting.service.js';
import { GoodsReceiptService } from './goods-receipt.service.js';
import {
  PurchasingKernel,
  conflict,
  json,
  type PurchasingRecord,
  type PurchasingTransaction,
} from './purchasing-kernel.service.js';
import { assertReversible, decimal, formatted, scaled } from './purchasing-quantity.js';
import { PurchaseReturnPhysicalPort } from './supplier-invoice.service.js';

// AP-03 (Owner decision 2026-12-04 no.2; PRD-PUR-007, BR-08.09, PUR-16/17): goods go back to the
// supplier from a posted goods receipt. The request moves nothing. Dispatch issues the stock through
// the canonical physical-return port and settles at once: what was never invoiced only shrinks what
// can still be billed; goods already on a posted supplier invoice reduce that payable at the invoice
// price (RETURN_CREDIT). Refunds/credit notes for invoices already paid are refused for now.
// Owner 2026-12-05: every purchase return is approved by the Pemeriksa (F0-B) before sending.

export const RETURN_READ = 'purchase.return.read';
export const RETURN_CREATE = 'purchase.return.create';
export const RETURN_DISPATCH = 'purchase.return.dispatch';
export const RETURN_SUBJECT = 'purchase.return';
const ENDED = ['REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED'];

const uuid = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu,
    'ID tidak valid',
  );
export const purchaseReturnSchema = z
  .object({
    goods_receipt_id: uuid,
    reason_code_id: uuid,
    notes: z.string().trim().max(500).nullable().optional(),
    lines: z
      .array(
        z
          .object({
            goods_receipt_item_id: uuid,
            qty_base: z.string().regex(/^\d{1,15}(?:\.\d{1,4})?$/u, 'Jumlah tidak valid'),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();

type ReturnRow = {
  id: string;
  company_id: string;
  branch_id: string;
  warehouse_id: string;
  supplier_id: string;
  supplier_name: string;
  goods_receipt_id: string;
  goods_receipt_no: string;
  return_date: string;
  status: string;
  settlement_type: string | null;
  reason_code_id: string;
  notes: string | null;
  return_value: string;
  offset_amount: string;
  dispatched_at: string | null;
  version_no: number;
  approval_request_id: string | null;
  approval_status: string | null;
  approval_no: string | null;
  created_by: string;
};
type ReturnLine = {
  id: string;
  line_no: number;
  goods_receipt_item_id: string;
  sku_id: string;
  sku: string;
  qty_base: string;
  unit_cost: string;
  supplier_invoice_item_id: string | null;
  offset_qty_base: string;
  offset_amount: string;
};

/** Money of qty (4 dp) x price (2 dp), rounded half-up to 2 dp. */
function moneyOf(qty: string, price: string, scale = 2) {
  const product = scaled(qty, 4) * scaled(price, scale);
  const divisor = 10n ** BigInt(4 + scale - 2);
  return formatted((product + divisor / 2n) / divisor, 2);
}

@Injectable()
export class PurchaseReturnService {
  constructor(
    readonly kernel: PurchasingKernel,
    private readonly receipts: GoodsReceiptService,
    private readonly port: PurchaseReturnPhysicalPort,
    private readonly inventory: InventoryPostingService,
    private readonly requests: ApprovalRequestService,
  ) {}

  private async row(trx: PurchasingTransaction, companyId: string, id: string, lock = false) {
    const row = (
      await sql<ReturnRow>`SELECT r.id,r.company_id,r.branch_id,r.warehouse_id,r.supplier_id,s.name supplier_name,
          r.goods_receipt_id,g.document_no goods_receipt_no,r.return_date::text,r.status,r.settlement_type,
          r.reason_code_id,r.notes,r.return_value::text,r.offset_amount::text,r.dispatched_at,r.version_no,
          r.approval_request_id,a.status approval_status,a.document_no approval_no,r.created_by
        FROM purchase_returns r JOIN suppliers s ON s.company_id=r.company_id AND s.id=r.supplier_id
        JOIN goods_receipts g ON g.company_id=r.company_id AND g.id=r.goods_receipt_id
        LEFT JOIN approval_requests a ON a.company_id=r.company_id AND a.id=r.approval_request_id
        WHERE r.company_id=${companyId} AND r.id=${id}::uuid ${lock ? sql`FOR UPDATE OF r` : sql``}`.execute(
        trx,
      )
    ).rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Retur pembelian tidak ditemukan.');
    return row;
  }

  private async lines(trx: PurchasingTransaction, companyId: string, id: string) {
    return (
      await sql<ReturnLine>`SELECT i.id,i.line_no,i.goods_receipt_item_id,i.sku_id,k.sku,i.qty_base::text,
          i.unit_cost::text,i.supplier_invoice_item_id,i.offset_qty_base::text,i.offset_amount::text
        FROM purchase_return_items i JOIN product_skus k ON k.company_id=i.company_id AND k.id=i.sku_id
        WHERE i.company_id=${companyId} AND i.purchase_return_id=${id}::uuid ORDER BY i.line_no`.execute(
        trx,
      )
    ).rows;
  }

  private async view(trx: PurchasingTransaction, companyId: string, id: string) {
    return json({
      ...(await this.row(trx, companyId, id)),
      lines: await this.lines(trx, companyId, id),
    }) as PurchasingRecord;
  }

  private async scope(trx: PurchasingTransaction, actor: ActorContext, row: ReturnRow) {
    if (
      !this.kernel.access.isContextAllowed(
        await this.kernel.access.scopes(actor, trx),
        actor.companyId,
        row.branch_id,
        row.warehouse_id,
      )
    )
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Retur pembelian tidak ditemukan.');
  }

  async detail(actor: ActorContext, rawId: string) {
    const id = uuid.parse(rawId);
    return this.kernel.db.transaction().execute(async (trx) => {
      await this.kernel.authorize(trx, actor, RETURN_READ);
      await this.scope(trx, actor, await this.row(trx, actor.companyId, id));
      return this.view(trx, actor.companyId, id);
    });
  }

  async list(actor: ActorContext) {
    return this.kernel.db.transaction().execute(async (trx) => {
      await this.kernel.authorize(trx, actor, RETURN_READ);
      const scopes = await this.kernel.access.scopes(actor, trx);
      const rows = (
        await sql<{
          id: string;
          branch_id: string;
          warehouse_id: string;
          supplier_name: string;
          goods_receipt_no: string;
          return_date: string;
          status: string;
          settlement_type: string | null;
          return_value: string;
          offset_amount: string;
          version_no: number;
          approval_status: string | null;
        }>`SELECT r.id,r.branch_id,r.warehouse_id,s.name supplier_name,g.document_no goods_receipt_no,
            r.return_date::text,r.status,r.settlement_type,r.return_value::text,r.offset_amount::text,r.version_no,
            a.status approval_status
          FROM purchase_returns r JOIN suppliers s ON s.company_id=r.company_id AND s.id=r.supplier_id
          JOIN goods_receipts g ON g.company_id=r.company_id AND g.id=r.goods_receipt_id
          LEFT JOIN approval_requests a ON a.company_id=r.company_id AND a.id=r.approval_request_id
          WHERE r.company_id=${actor.companyId} ORDER BY r.created_at DESC,r.id LIMIT 100`.execute(
          trx,
        )
      ).rows.filter((r) =>
        this.kernel.access.isContextAllowed(scopes, actor.companyId, r.branch_id, r.warehouse_id),
      );
      return json({ items: rows }) as PurchasingRecord;
    });
  }

  /** F0-B subject read for the purchase return approval adapter. */
  async approvalRow(trx: PurchasingTransaction, companyId: string, id: string, lock = false) {
    return this.row(trx, companyId, id, lock);
  }

  /** What the Pemeriksa approves: the return lines and value, fixed at request time. */
  async canonical(trx: PurchasingTransaction, row: ReturnRow) {
    return json({
      purchase_return_id: row.id,
      supplier: row.supplier_name,
      goods_receipt_no: row.goods_receipt_no,
      reason_code_id: row.reason_code_id,
      notes: row.notes,
      return_value: row.return_value,
      lines: (await this.lines(trx, row.company_id, row.id)).map((l) => ({
        goods_receipt_item_id: l.goods_receipt_item_id,
        sku: l.sku,
        qty_base: l.qty_base,
        unit_cost: l.unit_cost,
      })),
    });
  }

  async describe(trx: PurchasingTransaction, row: ReturnRow) {
    const lines = await this.lines(trx, row.company_id, row.id);
    return json({
      ringkasan: `Retur ke pemasok ${row.supplier_name} dari penerimaan ${row.goods_receipt_no}: ${lines.map((l) => `${l.sku} ${l.qty_base}`).join(', ')} (nilai Rp ${row.return_value}).`,
      pemasok: row.supplier_name,
      penerimaan: row.goods_receipt_no,
      nilai: row.return_value,
      catatan: row.notes,
      jika_disetujui:
        'Barang boleh dikirim ke pemasok; saat dikirim stok berkurang dan hutang ke pemasok dipotong bila sudah ditagih.',
    });
  }

  async lock(trx: PurchasingTransaction, companyId: string, id: string) {
    await this.row(trx, companyId, id, true);
  }

  /** F0-B activation: the Pemeriksa approved; the goods may now be sent. */
  async activate(trx: PurchasingTransaction, actor: ActorContext, id: string) {
    const row = await this.row(trx, actor.companyId, id, true);
    if (row.status !== 'REQUESTED') conflict('Retur pembelian ini tidak menunggu persetujuan.');
    await sql`UPDATE purchase_returns SET status='APPROVED',version_no=version_no+1
      WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(trx);
    return {
      id,
      status: 'APPROVED',
      version_no: row.version_no + 1,
      supplier: row.supplier_name,
      goods_receipt_no: row.goods_receipt_no,
      return_value: row.return_value,
    };
  }

  /** A return the Pemeriksa did not approve, or an approved one not sent, is cancelled. */
  async cancel(actor: ActorContext, rawId: string, key: string, expectedVersion: number) {
    const id = uuid.parse(rawId);
    z.string().min(1).max(128).parse(key);
    return this.kernel.command(
      actor,
      RETURN_CREATE,
      key,
      'purchase_return.cancel',
      { id, expectedVersion },
      async (trx) => {
        const row = await this.row(trx, actor.companyId, id);
        await this.kernel.authorize(trx, actor, RETURN_CREATE, row.branch_id, row.warehouse_id);
      },
      async (trx) => {
        const row = await this.row(trx, actor.companyId, id, true);
        if (row.version_no !== expectedVersion)
          throw new AppError(409, 'VERSION_CONFLICT', 'Retur pembelian sudah berubah; muat ulang.');
        if (!(
          row.status === 'APPROVED' ||
          (row.status === 'REQUESTED' && ENDED.includes(row.approval_status ?? ''))
        ))
          conflict(
            'Hanya retur yang ditolak Pemeriksa atau disetujui tetapi belum dikirim yang bisa dibatalkan.',
          );
        await sql`UPDATE purchase_returns SET status='CANCELLED',version_no=version_no+1
          WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(trx);
        const result = await this.view(trx, actor.companyId, id);
        await this.kernel.evidence(
          trx,
          actor,
          'purchase_return',
          id,
          'purchase.return.cancelled',
          result,
          row.branch_id,
        );
        return result;
      },
    );
  }

  /** PUR-16: request a return from a posted goods receipt; nothing moves. */
  async create(actor: ActorContext, key: string, raw: unknown) {
    const input = purchaseReturnSchema.parse(raw);
    z.string().min(1).max(128).parse(key);
    return this.kernel.command(
      actor,
      RETURN_CREATE,
      key,
      'purchase_return.create',
      input,
      async (trx) => {
        const receipt = await this.receipts.row(trx, actor, input.goods_receipt_id);
        await this.kernel.authorize(
          trx,
          actor,
          RETURN_CREATE,
          receipt.branch_id,
          receipt.warehouse_id,
        );
      },
      async (trx) => {
        const receipt = await this.receipts.row(trx, actor, input.goods_receipt_id);
        if (receipt.status !== 'POSTED')
          conflict('Retur pembelian hanya dari penerimaan barang yang sudah diposting.');
        await this.kernel.reason(trx, actor, input.reason_code_id, input.notes ?? null);
        const lines = await this.receipts.lines(trx, actor, receipt.id);
        const seen = new Set<string>();
        const items: { line: (typeof lines)[number]; qty: string }[] = [];
        for (const l of input.lines) {
          if (seen.has(l.goods_receipt_item_id)) conflict('Baris penerimaan dipilih dua kali.');
          seen.add(l.goods_receipt_item_id);
          const line = lines.find((x) => x.id === l.goods_receipt_item_id);
          if (!line) conflict('Baris retur harus dari penerimaan barang yang sama.');
          const qty = decimal(l.qty_base, 4, true);
          // Live (not yet dispatched) requests also hold their quantity.
          const pending = (
            await sql<{
              q: string;
            }>`SELECT coalesce(sum(i.qty_base),0)::text q FROM purchase_return_items i
              JOIN purchase_returns r ON r.company_id=i.company_id AND r.id=i.purchase_return_id
              LEFT JOIN approval_requests a ON a.company_id=r.company_id AND a.id=r.approval_request_id
              WHERE i.company_id=${actor.companyId} AND i.goods_receipt_item_id=${line.id}::uuid
                AND (r.status='APPROVED' OR (r.status='REQUESTED'
                  AND coalesce(a.status,'PENDING') NOT IN ('REJECTED','RETURNED','CANCELLED','EXPIRED')))`.execute(
              trx,
            )
          ).rows[0]!.q;
          const left = formatted(
            scaled(await this.receipts.remaining(trx, actor, line), 4) - scaled(pending, 4),
            4,
          );
          assertReversible(qty, left);
          items.push({ line, qty });
        }
        const id = randomUUID();
        const value = items.reduce(
          (sum, i) => sum + scaled(moneyOf(i.qty, i.line.unit_cost, 6), 2),
          0n,
        );
        await sql`INSERT INTO purchase_returns(id,company_id,branch_id,warehouse_id,supplier_id,goods_receipt_id,
            return_date,reason_code_id,notes,return_value,created_by)
          VALUES(${id},${actor.companyId},${receipt.branch_id}::uuid,${receipt.warehouse_id}::uuid,
            ${receipt.supplier_id}::uuid,${receipt.id}::uuid,current_date,${input.reason_code_id}::uuid,
            ${input.notes ?? null},${formatted(value, 2)}::numeric,${actor.userId})`.execute(trx);
        for (const [index, i] of items.entries())
          await sql`INSERT INTO purchase_return_items(id,company_id,purchase_return_id,line_no,goods_receipt_item_id,
              sku_id,qty_base,unit_cost,reason_code_id)
            VALUES(${randomUUID()},${actor.companyId},${id}::uuid,${index + 1},${i.line.id}::uuid,
              ${i.line.sku_id}::uuid,${i.qty}::numeric,${i.line.unit_cost}::numeric,${input.reason_code_id}::uuid)`.execute(
            trx,
          );
        const created = await this.row(trx, actor.companyId, id);
        const approval = await this.requests.createWithinTransaction(
          trx,
          actor,
          `purchase-return:${id}`,
          {
            subjectType: RETURN_SUBJECT,
            subjectId: id,
            actionCode: RETURN_CREATE,
            proposedPayload: await this.canonical(trx, created),
            payloadSchemaVersion: 1,
            expectedSubjectVersion: 1,
          },
        );
        await sql`UPDATE purchase_returns SET approval_request_id=${approval.id}::uuid
          WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(trx);
        const result = await this.view(trx, actor.companyId, id);
        await this.kernel.evidence(
          trx,
          actor,
          'purchase_return',
          id,
          'purchase.return.requested',
          result,
          receipt.branch_id,
        );
        return result;
      },
    );
  }

  /** PUR-17: goods leave for the supplier; stock and payable move together, once. */
  async dispatch(actor: ActorContext, rawId: string, key: string, expectedVersion: number) {
    const id = uuid.parse(rawId);
    z.string().min(1).max(128).parse(key);
    return this.kernel.command(
      actor,
      RETURN_DISPATCH,
      key,
      'purchase_return.dispatch',
      { id, expectedVersion },
      async (trx) => {
        const row = await this.row(trx, actor.companyId, id);
        await this.kernel.authorize(trx, actor, RETURN_DISPATCH, row.branch_id, row.warehouse_id);
      },
      async (trx) => {
        const row = await this.row(trx, actor.companyId, id, true);
        if (row.version_no !== expectedVersion)
          throw new AppError(409, 'VERSION_CONFLICT', 'Retur pembelian sudah berubah; muat ulang.');
        if (row.status === 'REQUESTED') conflict('Retur pembelian harus disetujui Pemeriksa dulu.');
        if (row.status !== 'APPROVED')
          conflict('Retur pembelian ini sudah dikirim atau dibatalkan.');
        const receipt = await this.receipts.row(trx, actor, row.goods_receipt_id);
        await this.receipts.lockReceiving(trx, actor, receipt);
        const lines = await this.lines(trx, actor.companyId, id);
        const receiptLines = await this.receipts.lines(trx, actor, receipt.id);
        const at = (
          await sql<{ at: Date }>`SELECT clock_timestamp() AS "at"`.execute(trx)
        ).rows[0]!.at.toISOString();
        // 1. Settlement per line: never-invoiced goods first, the rest offsets a posted invoice.
        const offsets: {
          line: ReturnLine;
          item: { id: string; supplier_invoice_id: string; unit_price: string };
          qty: string;
          amount: string;
        }[] = [];
        for (const line of lines) {
          const source = receiptLines.find((x) => x.id === line.goods_receipt_item_id)!;
          const remaining = scaled(await this.receipts.remaining(trx, actor, source), 4);
          const billed = (
            await sql<{
              invoiced: string;
              offset: string;
            }>`SELECT (SELECT coalesce(sum(qty_base),0) FROM supplier_invoice_items WHERE company_id=${actor.companyId}
                  AND goods_receipt_item_id=${source.id}::uuid)::text invoiced,
                (SELECT coalesce(sum(i.offset_qty_base),0) FROM purchase_return_items i JOIN purchase_returns r
                  ON r.company_id=i.company_id AND r.id=i.purchase_return_id
                  WHERE i.company_id=${actor.companyId} AND i.goods_receipt_item_id=${source.id}::uuid
                    AND r.status='DISPATCHED')::text "offset"`.execute(trx)
          ).rows[0]!;
          const onInvoices = scaled(billed.invoiced, 4) - scaled(billed.offset, 4);
          const unbilled = remaining - onInvoices > 0n ? remaining - onInvoices : 0n;
          const overflow = scaled(line.qty_base, 4) - unbilled;
          if (overflow <= 0n) continue;
          const qty = formatted(overflow, 4);
          const candidates = (
            await sql<{
              id: string;
              supplier_invoice_id: string;
              unit_price: string;
              tax_amount: string;
              open_qty: string;
              status: string;
            }>`SELECT it.id,it.supplier_invoice_id,it.unit_price::text,it.tax_amount::text,inv.status,
                (it.qty_base-coalesce((SELECT sum(p.offset_qty_base) FROM purchase_return_items p
                  JOIN purchase_returns pr ON pr.company_id=p.company_id AND pr.id=p.purchase_return_id
                  WHERE p.company_id=it.company_id AND p.supplier_invoice_item_id=it.id AND pr.status='DISPATCHED'),0))::text open_qty
              FROM supplier_invoice_items it JOIN supplier_invoices inv ON inv.company_id=it.company_id AND inv.id=it.supplier_invoice_id
              WHERE it.company_id=${actor.companyId} AND it.goods_receipt_item_id=${source.id}::uuid
              ORDER BY inv.created_at DESC,it.id`.execute(trx)
          ).rows;
          const item = candidates.find(
            (c) => c.status === 'POSTED' && scaled(c.open_qty, 4) >= overflow,
          );
          if (!item) {
            if (candidates.some((c) => c.status !== 'POSTED'))
              conflict(
                'Barang ini ada di tagihan pemasok yang belum dibukukan; bukukan atau selesaikan dulu.',
              );
            conflict('Barang retur tersebar di beberapa tagihan; retur per tagihan.');
          }
          if (scaled(item.tax_amount, 2) !== 0n)
            conflict('Retur dari tagihan berpajak belum didukung.');
          offsets.push({ line, item, qty, amount: moneyOf(qty, item.unit_price) });
        }
        // 2. Stock leaves the receipt location (canonical physical-return port + Inventory).
        const postingKey = `purchase-return:${id}`;
        for (const line of lines)
          await this.port.prepare(trx, actor, {
            goodsReceiptItemId: line.goods_receipt_item_id,
            sourceDocumentId: id,
            quantityBase: line.qty_base,
          });
        const posting = await this.inventory.postBatchWithinTransaction(
          trx,
          actor,
          postingKey,
          lines.map((line) => {
            const source = receiptLines.find((x) => x.id === line.goods_receipt_item_id)!;
            return {
              posting_type: 'PURCHASE_RETURN' as const,
              movement_type: 'PURCHASE_RETURN' as const,
              sku_id: line.sku_id,
              stock_location_id: source.stock_location_id,
              quantity: line.qty_base,
              occurred_at: at,
              reference_type: 'PURCHASE_RETURN',
              reference_id: id,
              reference_line_id: source.id,
            };
          }),
        );
        for (const line of lines)
          await this.port.record(trx, actor, {
            goodsReceiptItemId: line.goods_receipt_item_id,
            sourceDocumentId: id,
            inventoryPostingId: posting.posting_id,
            quantityBase: line.qty_base,
          });
        // 3. Payable: RETURN_CREDIT per offset line; the invoice cache moves like a payment.
        const payablePosting = offsets.length ? randomUUID() : null;
        let offsetTotal = 0n;
        for (const [index, o] of offsets.entries()) {
          const invoice = (
            await sql<{
              paid: string;
              remaining: string;
              supplier_id: string;
            }>`SELECT paid_amount_cache::text paid,remaining_amount_cache::text remaining,supplier_id
              FROM supplier_invoices WHERE company_id=${actor.companyId} AND id=${o.item.supplier_invoice_id}::uuid
              FOR UPDATE`.execute(trx)
          ).rows[0]!;
          if (scaled(o.amount, 2) > scaled(invoice.remaining, 2))
            conflict(
              'Tagihan pemasok untuk barang ini sudah dibayar; pengembalian uang/nota kredit pemasok belum tersedia.',
            );
          await sql`INSERT INTO payable_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,supplier_id,
              supplier_invoice_id,entry_type,amount_delta,reference_type,reference_id)
            VALUES(${randomUUID()},${actor.companyId},${payablePosting}::uuid,${index + 1},${at}::timestamptz,
              ${actor.userId},${invoice.supplier_id}::uuid,${o.item.supplier_invoice_id}::uuid,'RETURN_CREDIT',
              -${o.amount}::numeric,'purchase_return',${id}::uuid)`.execute(trx);
          await sql`UPDATE supplier_invoices SET version_no=version_no+1,
              paid_amount_cache=${formatted(scaled(invoice.paid, 2) + scaled(o.amount, 2), 2)}::numeric,
              remaining_amount_cache=${formatted(scaled(invoice.remaining, 2) - scaled(o.amount, 2), 2)}::numeric
            WHERE company_id=${actor.companyId} AND id=${o.item.supplier_invoice_id}::uuid`.execute(
            trx,
          );
          await sql`UPDATE purchase_return_items SET supplier_invoice_item_id=${o.item.id}::uuid,
              offset_qty_base=${o.qty}::numeric,offset_amount=${o.amount}::numeric
            WHERE company_id=${actor.companyId} AND id=${o.line.id}::uuid`.execute(trx);
          offsetTotal += scaled(o.amount, 2);
        }
        await sql`UPDATE purchase_returns SET status='DISPATCHED',version_no=version_no+1,
            settlement_type=${offsets.length ? 'PAYABLE_OFFSET' : 'NOT_INVOICED'},
            offset_amount=${formatted(offsetTotal, 2)}::numeric,inventory_posting_id=${posting.posting_id}::uuid,
            payable_posting_id=${payablePosting}::uuid,dispatched_at=${at}::timestamptz,
            dispatched_by=${actor.userId}::uuid,dispatch_txid=txid_current()
          WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(trx);
        const result = await this.view(trx, actor.companyId, id);
        await this.kernel.evidence(
          trx,
          actor,
          'purchase_return',
          id,
          'purchase.return.dispatched',
          result,
          row.branch_id,
        );
        return result;
      },
    );
  }
}
