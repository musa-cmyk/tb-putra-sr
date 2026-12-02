import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database } from '@tbpsr/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { SalesReadService } from './sales-read.service.js';

// PRINT-01 (Owner decisions 2026-11-19: NEXT-01 "Cetak struk", NEXT-03 thermal 80 mm).
// Workflow 03-A §16/S11: a posted sale can be printed and reprinted; every print is recorded with
// its copy number, user and time (document_prints, append-only), the document number never
// changes, and printing never touches the sale, stock or money. The receipt content is read from
// the posted invoice on the server, never from the browser.

const PERMISSION = 'sales.invoice.print';
const money = z.string().regex(/^-?\d+(?:\.\d{1,2})?$/u);
const qty = z.string().regex(/^\d+(?:\.\d{1,4})?$/u);

export const receiptPrintRequest = z
  .object({
    layout: z.literal('THERMAL_80').default('THERMAL_80'),
    reason: z
      .string()
      .transform((v) => v.normalize('NFC').trim().replace(/\s+/gu, ' '))
      .pipe(z.string().min(1).max(160))
      .nullish()
      .transform((v) => v ?? null),
  })
  .strict();

export const receiptPrint = z
  .object({
    print_id: z.string().uuid(),
    copy_no: z.number().int().positive(),
    reprint: z.boolean(),
    layout: z.literal('THERMAL_80'),
    printed_at: z.string(),
    printed_by: z.string(),
    store: z.object({
      company_name: z.string(),
      branch_name: z.string(),
      address_lines: z.array(z.string()),
      phone: z.string().nullable(),
    }),
    invoice: z.object({
      id: z.string().uuid(),
      document_no: z.string(),
      order_no: z.string(),
      posted_at: z.string(),
      cashier: z.string(),
      customer_name: z.string().nullable(),
    }),
    lines: z.array(
      z.object({
        line_no: z.number().int(),
        description: z.string(),
        qty,
        unit: z.string(),
        unit_price: money,
        discount_amount: money,
        line_total: money,
      }),
    ),
    totals: z.object({
      lines_total: money,
      delivery_fee: money,
      adjustment: money,
      tax: money,
      total: money,
      paid: money,
      remaining: money,
    }),
    payments: z.array(
      z.object({
        method_name: z.string(),
        method_type: z.string(),
        amount: money,
        tendered: money.nullable(),
        change: money.nullable(),
        reference_no: z.string().nullable(),
      }),
    ),
  })
  .strict();
export type ReceiptPrint = z.output<typeof receiptPrint>;

/** Readable address lines from the branch address JSON (known keys only, in a fixed order). */
export function addressLines(address: unknown): string[] {
  if (!address || typeof address !== 'object') return [];
  const value = address as Record<string, unknown>;
  const text = (key: string) =>
    typeof value[key] === 'string' && value[key].trim() ? value[key].trim() : null;
  const lines = [text('line1'), text('line2')];
  const area = ['village', 'district'].map(text).filter(Boolean).join(', ');
  const city = [text('city'), text('province'), text('postal_code')].filter(Boolean).join(', ');
  return [...lines, area, city].filter((line): line is string => Boolean(line));
}

@Injectable()
export class SalesReceiptPrintService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AccessPolicyService) private readonly access: AccessPolicyService,
    @Inject(SalesReadService) private readonly reads: SalesReadService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(IdempotencyService) private readonly idempotency: IdempotencyService,
  ) {}

  async print(actor: ActorContext, rawOrderId: string, key: string, body: unknown) {
    const orderId = z.string().uuid().parse(rawOrderId).toLowerCase();
    z.string().min(1).max(128).parse(key);
    const input = receiptPrintRequest.parse(body ?? {});
    // Same visibility as reading the sale (scope over branch, counter and every line location).
    const order = await this.reads.detail(actor, orderId);
    return this.db.transaction().execute(async (trx) => {
      if (!(await this.access.hasPermission(actor, PERMISSION, trx)))
        throw new AppError(403, 'FORBIDDEN', 'Operation is not permitted');
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: PERMISSION,
        key,
        requestHash: this.idempotency.requestHash({ actor: actor.userId, orderId, input }),
      });
      if (claim.replay) {
        const stored = receiptPrint.safeParse(claim.responseJson);
        if (!stored.success || claim.resourceId !== stored.data.print_id)
          throw new AppError(
            503,
            'DEPENDENCY_UNAVAILABLE',
            'Stored command receipt is unavailable',
          );
        return stored.data;
      }
      const invoice = (
        await sql<{
          id: string;
          document_no: string;
          status: string;
          branch_id: string;
          posted_at: Date;
          original_amount: string;
          paid: string;
          remaining: string;
          company_name: string;
          branch_name: string;
          address_json: unknown;
          phone: string | null;
          cashier: string;
          customer_name: string | null;
          due_date: string | null;
        }>`SELECT i.id,i.document_no,i.status,i.branch_id,i.posted_at,i.original_amount::text,
            CASE WHEN i.due_date>i.invoice_date THEN i.due_date::text END AS due_date,
            i.paid_amount_cache::text AS paid,i.remaining_amount_cache::text AS remaining,
            co.name AS company_name,b.name AS branch_name,b.address_json,b.phone,
            COALESCE(e.full_name,u.username) AS cashier,c.name AS customer_name
          FROM sales_invoices i
          JOIN companies co ON co.id=i.company_id
          JOIN branches b ON b.company_id=i.company_id AND b.id=i.branch_id
          JOIN users u ON u.company_id=i.company_id AND u.id=i.posted_by
          LEFT JOIN employees e ON e.company_id=u.company_id AND e.id=u.employee_id
          LEFT JOIN customers c ON c.company_id=i.company_id AND c.id=i.customer_id
          WHERE i.company_id=${actor.companyId} AND i.sales_order_id=${orderId}::uuid
          FOR SHARE OF i`.execute(trx)
      ).rows[0];
      if (!invoice || !['POSTED', 'LOCKED'].includes(invoice.status))
        throw new AppError(409, 'STATE_CONFLICT', 'Only a posted sale can be printed', false);
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`print:SALES_INVOICE:${invoice.id}`},0))`.execute(
        trx,
      );
      const lines = (
        await sql<
          ReceiptPrint['lines'][number]
        >`SELECT ii.line_no,ii.description,oi.qty::text AS qty,
            un.code AS unit,ii.unit_price::text,ii.discount_amount::text,ii.line_total::text
          FROM sales_invoice_items ii
          JOIN sales_order_items oi ON oi.company_id=ii.company_id AND oi.id=ii.sales_order_item_id
          JOIN units un ON un.company_id=oi.company_id AND un.id=oi.unit_id
          WHERE ii.company_id=${actor.companyId} AND ii.sales_invoice_id=${invoice.id}
          ORDER BY ii.line_no`.execute(trx)
      ).rows.map((line) => ({ ...line, qty: trimQty(line.qty) }));
      const sums = (
        await sql<{
          lines_total: string;
          tax: string;
        }>`SELECT COALESCE(sum(line_total),0)::text AS lines_total,
            COALESCE(sum(tax_amount),0)::text AS tax FROM sales_invoice_items
          WHERE company_id=${actor.companyId} AND sales_invoice_id=${invoice.id}`.execute(trx)
      ).rows[0]!;
      const payments = (
        await sql<{
          method_name: string;
          method_type: string;
          amount: string;
          line_amount: string;
          tendered: string | null;
          change: string | null;
          reference_no: string | null;
        }>`SELECT m.name AS method_name,m.method_type,pa.amount::text,pl.amount::text AS line_amount,
            t.tendered_amount::text AS tendered,t.change_amount::text AS change,pl.reference_no
          FROM payment_allocations pa
          JOIN payment_lines pl ON pl.company_id=pa.company_id AND pl.id=pa.payment_line_id
          JOIN payment_receipts r ON r.company_id=pl.company_id AND r.id=pl.payment_receipt_id
            AND r.status='POSTED'
          JOIN payment_methods m ON m.company_id=pl.company_id AND m.id=pl.payment_method_id
          LEFT JOIN payment_cash_tenders t ON t.company_id=pl.company_id AND t.payment_line_id=pl.id
          WHERE pa.company_id=${actor.companyId} AND pa.sales_invoice_id=${invoice.id}
          ORDER BY pa.allocated_at,pl.line_no`.execute(trx)
      ).rows.map(({ line_amount, ...payment }) =>
        // Tendered/change belong to the whole cash line; show them only when this invoice took it all.
        line_amount === payment.amount ? payment : { ...payment, tendered: null, change: null },
      );
      const copy =
        Number(
          (
            await sql<{ n: number }>`SELECT COALESCE(max(copy_no),0)::int AS n FROM document_prints
              WHERE company_id=${actor.companyId} AND document_type='SALES_INVOICE'
                AND document_id=${invoice.id}`.execute(trx)
          ).rows[0]?.n ?? 0,
        ) + 1;
      const printId = randomUUID();
      const printed = (
        await sql<{ printed_at: Date; printed_by: string }>`WITH inserted AS (
            INSERT INTO document_prints(id,company_id,branch_id,document_type,document_id,document_no,
              copy_no,layout,reason,printed_by)
            VALUES(${printId},${actor.companyId},${invoice.branch_id},'SALES_INVOICE',${invoice.id},
              ${invoice.document_no},${copy},${input.layout},${input.reason},${actor.userId})
            RETURNING printed_at,printed_by)
          SELECT inserted.printed_at,COALESCE(e.full_name,u.username) AS printed_by FROM inserted
          JOIN users u ON u.company_id=${actor.companyId} AND u.id=inserted.printed_by
          LEFT JOIN employees e ON e.company_id=u.company_id AND e.id=u.employee_id`.execute(trx)
      ).rows[0]!;
      const result = receiptPrint.parse({
        print_id: printId,
        copy_no: copy,
        reprint: copy > 1,
        layout: input.layout,
        printed_at: printed.printed_at.toISOString(),
        printed_by: printed.printed_by,
        store: {
          company_name: invoice.company_name,
          branch_name: invoice.branch_name,
          address_lines: addressLines(invoice.address_json),
          phone: invoice.phone,
        },
        invoice: {
          id: invoice.id,
          document_no: invoice.document_no,
          order_no: order.document_no,
          posted_at: invoice.posted_at.toISOString(),
          cashier: invoice.cashier,
          customer_name: invoice.customer_name,
          due_date: invoice.due_date,
        },
        lines,
        totals: {
          lines_total: sums.lines_total,
          // DLV-02: the delivery fee is its own line; the adjustment is only the Rp100 rounding.
          delivery_fee: order.fee_total,
          adjustment: subtract(
            subtract(invoice.original_amount, sums.lines_total),
            order.fee_total,
          ),
          tax: sums.tax,
          total: invoice.original_amount,
          paid: invoice.paid,
          remaining: invoice.remaining,
        },
        payments,
      });
      const action = copy > 1 ? 'sales.invoice.reprinted' : 'sales.invoice.printed';
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action,
        entityType: 'sales_invoice',
        entityId: invoice.id,
        requestId: actor.requestId,
        before: null,
        after: {
          print_id: printId,
          document_no: invoice.document_no,
          copy_no: copy,
          layout: input.layout,
          reason: input.reason,
        },
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'sales_invoice',
        aggregateId: invoice.id,
        eventType: 'document.printed',
        requestId: actor.requestId,
        payload: { print_id: printId, document_type: 'SALES_INVOICE', copy_no: copy },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: result,
        resourceType: 'document_print',
        resourceId: printId,
      });
      return result;
    });
  }
}

/** Exact decimal subtraction on 2-place money strings (no floating point). */
export function subtract(a: string, b: string): string {
  const cents = (v: string) => {
    const [whole = '0', frac = ''] = v.replace('-', '').split('.');
    const n = BigInt(whole) * 100n + BigInt((frac + '00').slice(0, 2));
    return v.startsWith('-') ? -n : n;
  };
  const d = cents(a) - cents(b);
  const abs = d < 0n ? -d : d;
  return `${d < 0n ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}

function trimQty(value: string) {
  return value.includes('.') ? value.replace(/\.?0+$/u, '') : value;
}
