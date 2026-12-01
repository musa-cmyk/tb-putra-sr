import { Inject, Injectable } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { OVERDUE_GRACE_DAYS } from '../customer-credit/customer-credit.service.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';
import { ReceivableCanonicalReader } from './receivable-canonical-reader.js';

// CRD-01c — Lock API PAY-07 (GET /receivables) and PAY-08 (GET /customers/{id}/receivable-ledger),
// REC-01 /finance/receivables. BR-05.12: aging buckets and overdue status come from the due date
// and the outstanding balance on receivable_ledger, never from a manual status or exposure_cache.
// Workflow 03-B §12 buckets: current (not yet due), 1-30, 31-60, 61-90, >90 days past due.
// Visibility: full company context without DENY (as the canonical reader); branch-limited users
// get SCOPE_FORBIDDEN until per-branch attribution exists. Read only; one consistent snapshot.

type Trx = Transaction<DatabaseSchema>;
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
export const receivableListQuery = z
  .object({
    only: z.enum(['OUTSTANDING', 'OVERDUE', 'ALL']).default('OUTSTANDING'),
    q: z.string().trim().max(100).optional(),
  })
  .strip();

export const BUCKETS = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus'] as const;
type Bucket = (typeof BUCKETS)[number];
export const bucketOf = (daysPastDue: number): Bucket =>
  daysPastDue <= 0
    ? 'current'
    : daysPastDue <= 30
      ? 'd1_30'
      : daysPastDue <= 60
        ? 'd31_60'
        : daysPastDue <= 90
          ? 'd61_90'
          : 'd90_plus';

type Row = {
  customer_id: string;
  customer_no: string;
  name: string;
  outstanding: string;
  current: string;
  d1_30: string;
  d31_60: string;
  d61_90: string;
  d90_plus: string;
  credit_balance: string;
  overdue_invoices: number;
  open_invoices: number;
  oldest_due_date: string | null;
  max_days_past_due: number | null;
  credit_limit: string | null;
  payment_term_days: number | null;
  credit_status: 'ACTIVE' | 'INACTIVE' | null;
};
const money = (cents: bigint) => formatted(cents, 2);
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;

@Injectable()
export class ReceivableAgingService {
  private readonly reader: ReceivableCanonicalReader;
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
  ) {
    this.reader = new ReceivableCanonicalReader(db, access);
  }

  private async authorize(trx: Trx, actor: ActorContext) {
    if (!(await this.access.hasPermission(actor, 'finance.receivable.read', trx)))
      throw new AppError(403, 'FORBIDDEN', 'Izin baca piutang diperlukan.');
    const scopes = await this.access.scopes(actor, trx);
    if (
      !this.access.isContextAllowed(scopes, actor.companyId) ||
      scopes.some((scope) => scope.effect === 'DENY')
    )
      throw new AppError(
        403,
        'SCOPE_FORBIDDEN',
        'Umur piutang hanya untuk akun dengan akses seluruh perusahaan.',
      );
  }

  private snapshot<T>(work: (trx: Trx) => Promise<T>) {
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .setAccessMode('read only')
      .execute(work);
  }

  /** PAY-07: one row per customer with a receivable history, bucketed by days past due. */
  async list(actor: ActorContext, raw: unknown) {
    const query = receivableListQuery.parse(raw ?? {});
    return this.snapshot(async (trx) => {
      await this.authorize(trx, actor);
      const asOf = (
        await sql<{ at: Date; day: string }>`SELECT clock_timestamp() AS "at",
          to_char((clock_timestamp() AT TIME ZONE 'Asia/Jakarta')::date,'YYYY-MM-DD') AS "day"`.execute(
          trx,
        )
      ).rows[0]!;
      const like = query.q ? `%${query.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
      const rows = (
        await sql<Row>`WITH bal AS (
            SELECT r.customer_id,r.sales_invoice_id,sum(r.amount_delta) balance
            FROM receivable_ledger r WHERE r.company_id=${actor.companyId}
            GROUP BY r.customer_id,r.sales_invoice_id),
          inv AS (
            SELECT b.customer_id,b.balance,i.due_date,
              (${asOf.day}::date-i.due_date) days
            FROM bal b JOIN sales_invoices i ON i.company_id=${actor.companyId} AND i.id=b.sales_invoice_id),
          un AS (SELECT customer_id,balance FROM bal WHERE sales_invoice_id IS NULL),
          per AS (
            SELECT customer_id,
              sum(balance) FILTER (WHERE balance>0 AND days<=0) cur,
              sum(balance) FILTER (WHERE balance>0 AND days BETWEEN 1 AND 30) a,
              sum(balance) FILTER (WHERE balance>0 AND days BETWEEN 31 AND 60) b,
              sum(balance) FILTER (WHERE balance>0 AND days BETWEEN 61 AND 90) c,
              sum(balance) FILTER (WHERE balance>0 AND days>90) d,
              sum(balance) FILTER (WHERE balance<0) neg,
              count(*) FILTER (WHERE balance>0 AND days>0)::int overdue_invoices,
              count(*) FILTER (WHERE balance>0)::int open_invoices,
              min(due_date) FILTER (WHERE balance>0) oldest,
              max(days) FILTER (WHERE balance>0) maxdays
            FROM inv GROUP BY customer_id),
          ids AS (SELECT customer_id FROM bal GROUP BY customer_id)
          SELECT c.id customer_id,c.customer_no,c.name,
            coalesce((SELECT sum(balance) FROM bal WHERE bal.customer_id=c.id),0)::numeric(19,2)::text outstanding,
            coalesce(per.cur,0)::numeric(19,2)::text "current",
            coalesce(per.a,0)::numeric(19,2)::text d1_30,
            coalesce(per.b,0)::numeric(19,2)::text d31_60,
            coalesce(per.c,0)::numeric(19,2)::text d61_90,
            coalesce(per.d,0)::numeric(19,2)::text d90_plus,
            (coalesce(per.neg,0)+coalesce((SELECT sum(balance) FROM un WHERE un.customer_id=c.id),0))::numeric(19,2)::text credit_balance,
            coalesce(per.overdue_invoices,0) overdue_invoices,coalesce(per.open_invoices,0) open_invoices,
            to_char(per.oldest,'YYYY-MM-DD') oldest_due_date,per.maxdays max_days_past_due,
            p.credit_limit::text credit_limit,p.payment_term_days,p.credit_status
          FROM ids JOIN customers c ON c.company_id=${actor.companyId} AND c.id=ids.customer_id
          LEFT JOIN per ON per.customer_id=c.id
          LEFT JOIN customer_credit_profiles p ON p.company_id=c.company_id AND p.customer_id=c.id
          WHERE (${like}::text IS NULL OR c.name ILIKE ${like} OR c.customer_no ILIKE ${like})
          ORDER BY coalesce(per.a,0)+coalesce(per.b,0)+coalesce(per.c,0)+coalesce(per.d,0) DESC,
            coalesce((SELECT sum(balance) FROM bal WHERE bal.customer_id=c.id),0) DESC,c.name,c.id`.execute(
          trx,
        )
      ).rows;
      const totals = Object.fromEntries(
        [...BUCKETS, 'outstanding', 'credit_balance'].map((k) => [k, 0n]),
      ) as Record<Bucket | 'outstanding' | 'credit_balance', bigint>;
      const customers = [];
      for (const row of rows) {
        const parts = BUCKETS.reduce((sum, k) => sum + scaled(row[k], 2), 0n);
        // Reconciliation: buckets + credit balance must equal the ledger total of the customer.
        if (parts + scaled(row.credit_balance, 2) !== scaled(row.outstanding, 2))
          throw new AppError(
            503,
            'DEPENDENCY_UNAVAILABLE',
            'Saldo piutang tidak dapat dicocokkan; muat ulang.',
            true,
          );
        const overdue = row.overdue_invoices > 0;
        if (query.only === 'OUTSTANDING' && scaled(row.outstanding, 2) === 0n) continue;
        if (query.only === 'OVERDUE' && !overdue) continue;
        for (const k of [...BUCKETS, 'outstanding', 'credit_balance'] as const)
          totals[k] += scaled(row[k], 2);
        const profile = row.credit_status
          ? {
              credit_limit: row.credit_limit!,
              payment_term_days: row.payment_term_days!,
              credit_status: row.credit_status,
              available: money(scaled(row.credit_limit!, 2) - scaled(row.outstanding, 2)),
            }
          : null;
        customers.push({
          customer_id: row.customer_id,
          customer_no: row.customer_no,
          name: row.name,
          outstanding: row.outstanding,
          buckets: Object.fromEntries(BUCKETS.map((k) => [k, row[k]])),
          credit_balance: row.credit_balance,
          open_invoices: row.open_invoices,
          overdue_invoices: row.overdue_invoices,
          oldest_due_date: row.oldest_due_date,
          max_days_past_due: row.max_days_past_due,
          state:
            scaled(row.outstanding, 2) === 0n
              ? 'NO_RECEIVABLE'
              : (row.max_days_past_due ?? 0) > OVERDUE_GRACE_DAYS && profile
                ? 'CREDIT_HOLD'
                : overdue
                  ? 'OVERDUE'
                  : 'CURRENT',
          credit: profile,
        });
      }
      return json({
        data_as_of: asOf.at.toISOString(),
        as_of_date: asOf.day,
        grace_days: OVERDUE_GRACE_DAYS,
        filter: query,
        totals: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, money(v)])),
        customers,
      });
    });
  }

  /** PAY-08: the customer's immutable sub-ledger (canonical capture) with invoice aging. */
  async ledger(actor: ActorContext, rawCustomerId: string) {
    const customerId = uuid.parse(rawCustomerId);
    const capture = await this.reader.captureCustomer(actor, customerId);
    if (capture.status !== 'RECONCILED')
      throw new AppError(
        503,
        'DEPENDENCY_UNAVAILABLE',
        'Data piutang pelanggan belum dapat dipastikan; muat ulang.',
        true,
      );
    return this.snapshot(async (trx) => {
      await this.authorize(trx, actor);
      const day = (
        await sql<{
          day: string;
        }>`SELECT to_char((clock_timestamp() AT TIME ZONE 'Asia/Jakarta')::date,
          'YYYY-MM-DD') AS "day"`.execute(trx)
      ).rows[0]!.day;
      const customer = (
        await sql<{
          id: string;
          customer_no: string;
          name: string;
          credit_limit: string | null;
          payment_term_days: number | null;
          credit_status: string | null;
        }>`SELECT c.id,c.customer_no,c.name,p.credit_limit::text credit_limit,p.payment_term_days,
            p.credit_status FROM customers c
          LEFT JOIN customer_credit_profiles p ON p.company_id=c.company_id AND p.customer_id=c.id
          WHERE c.company_id=${actor.companyId} AND c.id=${customerId}::uuid`.execute(trx)
      ).rows[0];
      if (!customer) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Pelanggan tidak tersedia.');
      const entries = [...capture.entries];
      const invoiceIds = [...new Set(entries.map((e) => e.sales_invoice_id).filter(Boolean))];
      const allocationIds = [
        ...new Set(entries.map((e) => e.payment_allocation_id).filter(Boolean)),
      ];
      const invoices = invoiceIds.length
        ? (
            await sql<{
              id: string;
              document_no: string;
              invoice_date: string;
              due_date: string;
              original_amount: string;
              status: string;
              days: number;
            }>`SELECT id,document_no,to_char(invoice_date,'YYYY-MM-DD') invoice_date,
                to_char(due_date,'YYYY-MM-DD') due_date,original_amount::text original_amount,status,
                (${day}::date-due_date) days
              FROM sales_invoices WHERE company_id=${actor.companyId}
                AND id=ANY(${invoiceIds}::uuid[])`.execute(trx)
          ).rows
        : [];
      const receipts = allocationIds.length
        ? (
            await sql<{ allocation_id: string; document_no: string }>`SELECT a.id allocation_id,
                r.document_no FROM payment_allocations a
              JOIN payment_lines l ON l.company_id=a.company_id AND l.id=a.payment_line_id
              JOIN payment_receipts r ON r.company_id=l.company_id AND r.id=l.payment_receipt_id
              WHERE a.company_id=${actor.companyId} AND a.id=ANY(${allocationIds}::uuid[])`.execute(
              trx,
            )
          ).rows
        : [];
      const invoiceById = new Map(invoices.map((i) => [i.id, i]));
      const receiptByAllocation = new Map(receipts.map((r) => [r.allocation_id, r.document_no]));
      const balanceByInvoice = new Map<string, bigint>();
      entries.sort(
        (a, b) =>
          String(a.occurred_at).localeCompare(String(b.occurred_at)) ||
          String(a.posting_id).localeCompare(String(b.posting_id)) ||
          Number(a.sequence_no) - Number(b.sequence_no),
      );
      let running = 0n;
      const lines = entries.map((e) => {
        const delta = scaled(String(e.amount_delta), 2);
        running += delta;
        if (e.sales_invoice_id)
          balanceByInvoice.set(
            e.sales_invoice_id,
            (balanceByInvoice.get(e.sales_invoice_id) ?? 0n) + delta,
          );
        return {
          id: e.id,
          occurred_at: e.occurred_at,
          entry_type: e.entry_type,
          amount_delta: e.amount_delta,
          running_balance: money(running),
          invoice_document_no: e.sales_invoice_id
            ? (invoiceById.get(e.sales_invoice_id)?.document_no ?? null)
            : null,
          receipt_document_no: e.payment_allocation_id
            ? (receiptByAllocation.get(e.payment_allocation_id) ?? null)
            : null,
        };
      });
      if (money(running) !== capture.projection.balance)
        throw new AppError(
          503,
          'DEPENDENCY_UNAVAILABLE',
          'Saldo piutang tidak dapat dicocokkan; muat ulang.',
          true,
        );
      const openInvoices = invoices
        .map((i) => ({ ...i, balance: balanceByInvoice.get(i.id) ?? 0n }))
        .filter((i) => i.balance !== 0n)
        .sort(
          (a, b) =>
            a.due_date.localeCompare(b.due_date) || a.document_no.localeCompare(b.document_no),
        )
        .map((i) => ({
          id: i.id,
          document_no: i.document_no,
          invoice_date: i.invoice_date,
          due_date: i.due_date,
          original_amount: i.original_amount,
          balance: money(i.balance),
          days_past_due: Math.max(0, i.days),
          bucket: i.balance > 0n ? bucketOf(i.days) : null,
        }));
      return json({
        data_as_of: capture.projection.as_of,
        as_of_date: day,
        grace_days: OVERDUE_GRACE_DAYS,
        customer: {
          id: customer.id,
          customer_no: customer.customer_no,
          name: customer.name,
        },
        credit: customer.credit_status
          ? {
              credit_limit: customer.credit_limit,
              payment_term_days: customer.payment_term_days,
              credit_status: customer.credit_status,
            }
          : null,
        balance: capture.projection.balance,
        open_invoices: openInvoices,
        entries: lines.reverse(),
      });
    });
  }
}
