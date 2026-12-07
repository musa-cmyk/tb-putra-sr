import { Inject, Injectable } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';

// RPT-SALES-01 (PRD-RPT-001/002, BR-12.01/02/03/05/07/10; RPT-01 preview). Read-only sales
// summary for a period of Asia/Jakarta days. Date basis is declared per metric:
//   - sales: invoice posting date (sales_invoices.posted_at);
//   - payments: receipt posting date (payment_receipts.posted_at, status POSTED);
//   - voids: void posting date (sales_order_voids.posted_at, status POSTED);
//   - returns: return settlement date (sales_return_settlements.settled_at).
// Booked sales exclude voided (REVERSED) invoices (BR-12.03); voids are shown separately.
// Net sales = booked sales - settled sales returns (BR-12.05).
// COST-01 (Owner 2026-11-26, closes BR-06.11/BR-12.12): gross profit = net goods sales - COGS,
// where COGS is the inventory ledger value at issue (SALE_ISSUE: at invoice posting for pickup,
// at proof of delivery for delivery) and a settled return gives back the value its goods came
// in with. A line whose goods are not all issued yet, or whose cost is unknown, is shown apart
// and never counted as zero cost. Cost and profit need `report.margin.read` (PRD: "Cost dan aksi
// finance mengikuti permission"). Branch scope follows the user (BR-12.07).

type Trx = Transaction<DatabaseSchema>;
export const METRIC_VERSION = 'SALES-SUMMARY-2';
export const MARGIN_PERMISSION = 'report.margin.read';
export const MAX_DAYS = 31;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
export const salesSummaryQuery = z
  .object({
    from: day.optional(),
    to: day.optional(),
    branch_id: z
      .string()
      .uuid()
      .transform((v) => v.toLowerCase())
      .optional(),
  })
  .strip();

/** Whole calendar days from..to inclusive; rejects impossible dates such as 2026-02-30. */
export function daySpan(from: string, to: string) {
  const at = (v: string) => {
    const [y, m, d] = v.split('-').map(Number) as [number, number, number];
    const t = Date.UTC(y, m - 1, d);
    if (new Date(t).toISOString().slice(0, 10) !== v)
      throw new AppError(422, 'VALIDATION_FAILED', 'Tanggal laporan tidak valid.');
    return t;
  };
  const days = Math.round((at(to) - at(from)) / 86_400_000) + 1;
  return { ok: days >= 1, days };
}

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;

@Injectable()
export class SalesSummaryService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
  ) {}

  /** Branches the actor may report on; DENY on a branch (or above) removes it. */
  private async branches(trx: Trx, actor: ActorContext) {
    const scopes = await this.access.scopes(actor, trx);
    const all = (
      await sql<{
        id: string;
        code: string;
        name: string;
      }>`SELECT id,code,name FROM branches WHERE company_id=${actor.companyId}
          AND deleted_at IS NULL ORDER BY code,id`.execute(trx)
    ).rows;
    return all.filter((b) => this.access.isContextAllowed(scopes, actor.companyId, b.id));
  }

  async summary(actor: ActorContext, raw: unknown) {
    const parsed = salesSummaryQuery.safeParse(raw ?? {});
    if (!parsed.success)
      throw new AppError(422, 'VALIDATION_FAILED', 'Filter laporan tidak valid.');
    const query = parsed.data;
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .setAccessMode('read only')
      .execute(async (trx) => {
        for (const permission of ['report.read', 'sales.order.read'])
          if (!(await this.access.hasPermission(actor, permission, trx)))
            throw new AppError(403, 'FORBIDDEN', 'Izin laporan penjualan diperlukan.');
        const withPayments = await this.access.hasPermission(actor, 'payment.receipt.read', trx);
        const withMargin = await this.access.hasPermission(actor, MARGIN_PERMISSION, trx);
        const today = (
          await sql<{ at: Date; day: string }>`SELECT clock_timestamp() AS "at",
            to_char((clock_timestamp() AT TIME ZONE 'Asia/Jakarta')::date,'YYYY-MM-DD') AS "day"`.execute(
            trx,
          )
        ).rows[0]!;
        const from = query.from ?? query.to ?? today.day;
        const to = query.to ?? (query.from ? query.from : today.day);
        const span = daySpan(from, to);
        if (!span.ok || span.days > MAX_DAYS)
          throw new AppError(
            422,
            'VALIDATION_FAILED',
            `Rentang tanggal harus urut dan paling lama ${MAX_DAYS} hari.`,
          );
        const allowed = await this.branches(trx, actor);
        if (query.branch_id && !allowed.some((b) => b.id === query.branch_id))
          throw new AppError(403, 'SCOPE_FORBIDDEN', 'Cabang ini di luar akses akun Anda.');
        const scope = query.branch_id ? allowed.filter((b) => b.id === query.branch_id) : allowed;
        const ids = scope.map((b) => b.id);
        if (!ids.length)
          throw new AppError(403, 'SCOPE_FORBIDDEN', 'Akun Anda tidak memiliki akses cabang.');
        const branchList = sql.join(ids.map((id) => sql`${id}::uuid`));
        // Jakarta-day window as timestamptz bounds (half-open).
        const lo = sql`(${from}::date::timestamp AT TIME ZONE 'Asia/Jakarta')`;
        const hi = sql`((${to}::date + 1)::timestamp AT TIME ZONE 'Asia/Jakarta')`;
        const jday = (col: string) =>
          sql`to_char((${sql.ref(col)} AT TIME ZONE 'Asia/Jakarta')::date,'YYYY-MM-DD')`;

        const invoices = (
          await sql<{
            day: string;
            branch_id: string;
            status: string;
            settlement: string;
            invoices: number;
            amount: string;
            discount: string;
          }>`SELECT ${jday('i.posted_at')} AS day,i.branch_id,i.status,
                coalesce(o.settlement_intent,'CASH') settlement,count(*)::int invoices,
                sum(i.original_amount)::numeric(19,2)::text amount,
                sum(o.discount_total)::numeric(19,2)::text discount
              FROM sales_invoices i
              JOIN sales_orders o ON o.company_id=i.company_id AND o.id=i.sales_order_id
              WHERE i.company_id=${actor.companyId} AND i.branch_id IN (${branchList})
                AND i.status IN ('POSTED','REVERSED') AND i.posted_at>=${lo} AND i.posted_at<${hi}
              GROUP BY 1,2,3,4`.execute(trx)
        ).rows;
        const voids = (
          await sql<{
            day: string;
            voids: number;
            refund: string;
          }>`SELECT ${jday('v.posted_at')} AS day,count(*)::int voids,
                sum(v.refund_amount)::numeric(19,2)::text refund
              FROM sales_order_voids v
              WHERE v.company_id=${actor.companyId} AND v.branch_id IN (${branchList})
                AND v.status='POSTED' AND v.posted_at>=${lo} AND v.posted_at<${hi}
              GROUP BY 1`.execute(trx)
        ).rows;
        const payments = withPayments
          ? (
              await sql<{
                day: string;
                code: string;
                name: string;
                method_type: string;
                receipts: number;
                amount: string;
              }>`SELECT ${jday('r.posted_at')} AS day,m.code,m.name,m.method_type,
                    count(DISTINCT r.id)::int receipts,sum(l.amount)::numeric(19,2)::text amount
                  FROM payment_receipts r
                  JOIN payment_lines l ON l.company_id=r.company_id AND l.payment_receipt_id=r.id
                  JOIN payment_methods m ON m.company_id=l.company_id AND m.id=l.payment_method_id
                  WHERE r.company_id=${actor.companyId} AND r.branch_id IN (${branchList})
                    AND r.status='POSTED' AND r.posted_at>=${lo} AND r.posted_at<${hi}
                  GROUP BY 1,2,3,4`.execute(trx)
            ).rows
          : null;
        const products = (
          await sql<{
            sku_id: string;
            sku: string;
            name: string;
            unit: string;
            qty_base: string;
            amount: string;
            orders: number;
          }>`SELECT s.id sku_id,s.sku,p.name,u.name unit,
                sum(it.qty_base)::text qty_base,sum(it.line_total)::numeric(19,2)::text amount,
                count(DISTINCT it.sales_order_id)::int orders
              FROM sales_invoices i
              JOIN sales_order_items it ON it.company_id=i.company_id AND it.sales_order_id=i.sales_order_id
              JOIN product_skus s ON s.company_id=it.company_id AND s.id=it.sku_id
              JOIN products p ON p.company_id=s.company_id AND p.id=s.product_id
              JOIN units u ON u.company_id=s.company_id AND u.id=s.base_unit_id
              WHERE i.company_id=${actor.companyId} AND i.branch_id IN (${branchList})
                AND i.status='POSTED' AND i.posted_at>=${lo} AND i.posted_at<${hi}
              GROUP BY s.id,s.sku,p.name,u.name
              ORDER BY sum(it.line_total) DESC,s.sku LIMIT 10`.execute(trx)
        ).rows;

        // Sales returns settled in the period (RET-06), at their settlement date.
        const settledReturns = (
          await sql<{
            day: string;
            returns: number;
            value: string;
          }>`SELECT ${jday('k.settled_at')} AS day,count(*)::int returns,
                -- FEE-01: the restocking fee stays with the store, so it is not taken off sales.
                sum(k.return_value-k.restocking_fee-k.pickup_fee)::numeric(19,2)::text value
              FROM sales_return_settlements k
              JOIN sales_returns r ON r.company_id=k.company_id AND r.id=k.sales_return_id
              WHERE k.company_id=${actor.companyId} AND r.branch_id IN (${branchList})
                AND k.settled_at>=${lo} AND k.settled_at<${hi}
              GROUP BY 1`.execute(trx)
        ).rows;
        // COST-01: per invoice line, what has left stock and at what recorded cost.
        const costLines = withMargin
          ? (
              await sql<{
                line_total: string;
                issued: string;
                qty: string;
                cost: string | null;
                known: boolean | null;
              }>`WITH lines AS (
                  SELECT it.id,it.line_total,it.qty_base,i.id invoice_id
                  FROM sales_invoices i
                  JOIN sales_order_items it ON it.company_id=i.company_id AND it.sales_order_id=i.sales_order_id
                  WHERE i.company_id=${actor.companyId} AND i.branch_id IN (${branchList})
                    AND i.status='POSTED' AND i.posted_at>=${lo} AND i.posted_at<${hi}),
                issued AS (
                  SELECT l.reference_line_id item_id,l.qty_delta_base q,l.value_delta v
                  FROM inventory_ledger l JOIN lines ON lines.id=l.reference_line_id
                    AND lines.invoice_id=l.reference_id
                  WHERE l.company_id=${actor.companyId} AND l.movement_type='SALE_ISSUE'
                    AND l.reference_type='SALES_INVOICE'
                  UNION ALL
                  SELECT d.sales_order_item_id,l.qty_delta_base,l.value_delta
                  FROM delivery_order_completion_items ci
                  JOIN delivery_order_items d ON d.company_id=ci.company_id AND d.id=ci.delivery_order_item_id
                  JOIN lines ON lines.id=d.sales_order_item_id
                  JOIN inventory_ledger l ON l.company_id=ci.company_id AND l.id=ci.issue_ledger_id
                  WHERE ci.company_id=${actor.companyId})
                SELECT lines.line_total::text,coalesce(-sum(issued.q),0)::text issued,
                  lines.qty_base::text qty,(-sum(issued.v))::numeric(19,2)::text cost,
                  bool_and(issued.v IS NOT NULL) known
                FROM lines LEFT JOIN issued ON issued.item_id=lines.id
                GROUP BY lines.id,lines.line_total,lines.qty_base`.execute(trx)
            ).rows
          : [];
        // A settled return gives back the value its goods came in with (RET-04/05 receipt).
        const returnCosts = withMargin
          ? (
              await sql<{
                value: string;
                cost: string | null;
                known: boolean | null;
              }>`SELECT (k.return_value-k.restocking_fee-k.pickup_fee)::text value,
                  (SELECT sum(l.value_delta) FROM sales_return_receipts rc
                    JOIN inventory_ledger l ON l.company_id=rc.company_id
                      AND l.inventory_posting_id=rc.inventory_posting_id
                    WHERE rc.company_id=k.company_id AND rc.sales_return_id=k.sales_return_id)::numeric(19,2)::text cost,
                  (SELECT bool_and(l.value_delta IS NOT NULL) FROM sales_return_receipts rc
                    JOIN inventory_ledger l ON l.company_id=rc.company_id
                      AND l.inventory_posting_id=rc.inventory_posting_id
                    WHERE rc.company_id=k.company_id AND rc.sales_return_id=k.sales_return_id) known
                FROM sales_return_settlements k
                JOIN sales_returns r ON r.company_id=k.company_id AND r.id=k.sales_return_id
                WHERE k.company_id=${actor.companyId} AND r.branch_id IN (${branchList})
                  AND k.settled_at>=${lo} AND k.settled_at<${hi}`.execute(trx)
            ).rows
          : [];

        // Aggregate in cents (bigint) to avoid floating point.
        const cents = (v: string | null | undefined) => {
          const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/u.exec(v ?? '0');
          if (!m) throw new Error('bad decimal');
          const c = BigInt(m[2]!) * 100n + BigInt((m[3] ?? '').padEnd(2, '0') || '0');
          return m[1] ? -c : c;
        };
        const money = (c: bigint) => {
          const neg = c < 0n,
            a = neg ? -c : c;
          return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
        };
        const days = new Map<
          string,
          { invoices: number; booked: bigint; voided: bigint; returned: bigint; collected: bigint }
        >();
        const dayRow = (d: string) => {
          let r = days.get(d);
          if (!r)
            days.set(d, (r = { invoices: 0, booked: 0n, voided: 0n, returned: 0n, collected: 0n }));
          return r;
        };
        const perBranch = new Map<string, { invoices: number; booked: bigint }>();
        let booked = 0n,
          cash = 0n,
          credit = 0n,
          discount = 0n,
          invoiceCount = 0,
          voidedInvoices = 0,
          voidedAmount = 0n;
        for (const r of invoices) {
          const amount = cents(r.amount);
          if (r.status === 'REVERSED') {
            voidedInvoices += r.invoices;
            voidedAmount += amount;
            dayRow(r.day).voided += amount;
            continue;
          }
          booked += amount;
          invoiceCount += r.invoices;
          discount += cents(r.discount);
          if (r.settlement === 'CREDIT') credit += amount;
          else cash += amount;
          const d = dayRow(r.day);
          d.invoices += r.invoices;
          d.booked += amount;
          const b = perBranch.get(r.branch_id) ?? { invoices: 0, booked: 0n };
          b.invoices += r.invoices;
          b.booked += amount;
          perBranch.set(r.branch_id, b);
        }
        let refunds = 0n,
          voidCount = 0;
        for (const v of voids) {
          refunds += cents(v.refund);
          voidCount += v.voids;
        }
        let returned = 0n,
          returnCount = 0;
        for (const r of settledReturns) {
          returned += cents(r.value);
          returnCount += r.returns;
          dayRow(r.day).returned += cents(r.value);
        }
        // COST-01 profit, only with the margin permission.
        const profit = (() => {
          if (!withMargin) return null;
          const qty = (v: string) => {
            const [i = '0', f = ''] = v.split('.');
            return BigInt(i) * 10000n + BigInt((f + '0000').slice(0, 4));
          };
          let costedSales = 0n,
            cogs = 0n,
            pendingSales = 0n,
            pendingLines = 0,
            unknownSales = 0n,
            unknownLines = 0;
          for (const l of costLines) {
            const total = cents(l.line_total);
            if (qty(l.issued) < qty(l.qty)) {
              pendingSales += total;
              pendingLines++;
            } else if (!l.known || l.cost === null) {
              unknownSales += total;
              unknownLines++;
            } else {
              costedSales += total;
              cogs += cents(l.cost);
            }
          }
          let costedReturns = 0n,
            returnCost = 0n,
            unknownReturns = 0n;
          for (const r of returnCosts) {
            if (!r.known || r.cost === null) unknownReturns += cents(r.value);
            else {
              costedReturns += cents(r.value);
              returnCost += cents(r.cost);
            }
          }
          const netSales = costedSales - costedReturns,
            netCogs = cogs - returnCost,
            gross = netSales - netCogs;
          // Margin in basis points of net sales, HALF_UP; null without sales.
          const bp =
            netSales > 0n
              ? ((gross * 10000n * 2n) / netSales + (gross >= 0n ? 1n : -1n)) / 2n
              : null;
          return {
            method: 'WEIGHTED_AVERAGE',
            goods_sales: money(costedSales),
            cogs: money(cogs),
            returns_value: money(costedReturns),
            returns_cost: money(returnCost),
            net_goods_sales: money(netSales),
            net_cogs: money(netCogs),
            gross_profit: money(gross),
            margin_percent: bp === null ? null : money(bp),
            not_delivered: { lines: pendingLines, sales: money(pendingSales) },
            unknown_cost: { lines: unknownLines, sales: money(unknownSales) },
            unknown_cost_returns: money(unknownReturns),
          };
        })();
        let collected = 0n;
        const methods = new Map<
          string,
          { code: string; name: string; method_type: string; receipts: number; amount: bigint }
        >();
        for (const p of payments ?? []) {
          const amount = cents(p.amount);
          collected += amount;
          dayRow(p.day).collected += amount;
          const m = methods.get(p.code) ?? {
            code: p.code,
            name: p.name,
            method_type: p.method_type,
            receipts: 0,
            amount: 0n,
          };
          m.receipts += p.receipts;
          m.amount += amount;
          methods.set(p.code, m);
        }
        return json({
          data_as_of: today.at.toISOString(),
          metric_version: METRIC_VERSION,
          period: { from, to, days: span.days, timezone: 'Asia/Jakarta' },
          date_basis: {
            sales: 'INVOICE_POSTED',
            payments: 'RECEIPT_POSTED',
            voids: 'VOID_POSTED',
            returns: 'RETURN_SETTLED',
          },
          scope: {
            all_allowed: !query.branch_id,
            branches: scope,
          },
          totals: {
            invoices: invoiceCount,
            booked_sales: money(booked),
            cash_sales: money(cash),
            credit_sales: money(credit),
            discount_total: money(discount),
            average_sale: money(invoiceCount ? booked / BigInt(invoiceCount) : 0n),
            voided_invoices: voidedInvoices,
            voided_amount: money(voidedAmount),
            voids_posted: voidCount,
            void_refunds: money(refunds),
            returns_settled: returnCount,
            returns_value: money(returned),
            net_sales: money(booked - returned),
            collected: payments ? money(collected) : null,
          },
          days: [...days.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([date, r]) => ({
              date,
              invoices: r.invoices,
              booked_sales: money(r.booked),
              voided_amount: money(r.voided),
              returns_value: money(r.returned),
              collected: payments ? money(r.collected) : null,
            })),
          payments_by_method: payments
            ? [...methods.values()]
                .sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0))
                .map((m) => ({ ...m, amount: money(m.amount) }))
            : null,
          branches: scope.map((b) => ({
            branch_id: b.id,
            code: b.code,
            name: b.name,
            invoices: perBranch.get(b.id)?.invoices ?? 0,
            booked_sales: money(perBranch.get(b.id)?.booked ?? 0n),
          })),
          top_products: products,
          profit,
        });
      });
  }
}
