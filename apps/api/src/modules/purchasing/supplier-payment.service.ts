import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import {
  PurchasingKernel,
  conflict,
  json,
  type PurchasingRecord,
  type PurchasingTransaction,
} from './purchasing-kernel.service.js';
import { decimal, formatted, scaled } from './purchasing-quantity.js';

// AP-02 (Owner decision 2026-12-04 no.2; PUR-14/15, AC-PAYB-01-03/05): the Owner/Finance pays a
// supplier against posted supplier invoices. A draft holds the allocations; posting reduces the
// payable once (payable_ledger PAYMENT per allocation, invoice caches) and moves the money: cash
// from the payer's own open drawer in the branch, or a bank transfer with the store account and
// transfer reference. Retries replay; stale versions and over-allocation are refused.

export const PAYMENT_READ = 'payable.payment.read';
export const PAYMENT_CREATE = 'payable.payment.create';
export const PAYMENT_POST = 'payable.payment.post';

const uuid = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu,
    'ID tidak valid',
  );
const money = z.string().regex(/^\d{1,17}(?:\.\d{1,2})?$/u, 'Jumlah tidak valid');
export const supplierPaymentSchema = z
  .object({
    branch_id: uuid,
    supplier_id: uuid,
    payment_method_id: uuid,
    bank_id: uuid.nullable().optional(),
    reference_no: z
      .string()
      .transform((v) => v.normalize('NFC').trim())
      .pipe(z.string().min(1).max(160))
      .nullable()
      .optional(),
    notes: z.string().trim().max(500).nullable().optional(),
    allocations: z
      .array(z.object({ supplier_invoice_id: uuid, amount: money }).strict())
      .min(1)
      .max(100),
  })
  .strict();
export const payablesQuerySchema = z
  .object({ supplier_id: uuid.optional(), branch_id: uuid.optional() })
  .strict();

type Payment = {
  id: string;
  company_id: string;
  branch_id: string;
  supplier_id: string;
  supplier_name: string;
  status: string;
  payment_method_id: string;
  method_type: string;
  method_name: string;
  bank_id: string | null;
  bank_name: string | null;
  reference_no: string | null;
  total_amount: string;
  notes: string | null;
  paid_at: string | null;
  cash_session_id: string | null;
  version_no: number;
  created_by: string;
};
type Allocation = {
  id: string;
  supplier_invoice_id: string;
  supplier_invoice_no: string;
  amount: string;
};

@Injectable()
export class SupplierPaymentService {
  constructor(readonly kernel: PurchasingKernel) {}

  private async scope(trx: PurchasingTransaction, actor: ActorContext, branchId: string) {
    if (
      !this.kernel.access.isContextAllowed(
        await this.kernel.access.scopes(actor, trx),
        actor.companyId,
        branchId,
      )
    )
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Pembayaran supplier tidak ditemukan.');
  }

  /** PAYB-02: posted invoices that still have a payable, oldest due date first. */
  async payables(actor: ActorContext, raw: unknown) {
    const q = payablesQuerySchema.parse(raw);
    return this.kernel.db.transaction().execute(async (trx) => {
      await this.kernel.authorize(trx, actor, PAYMENT_READ);
      const scopes = await this.kernel.access.scopes(actor, trx);
      const rows = (
        await sql<{
          id: string;
          branch_id: string;
          supplier_id: string;
          supplier_name: string;
          supplier_invoice_no: string;
          invoice_date: string;
          due_date: string;
          original_amount: string;
          remaining_amount: string;
          version_no: number;
          days_overdue: number;
        }>`SELECT i.id,i.branch_id,i.supplier_id,s.name supplier_name,i.supplier_invoice_no,
            i.invoice_date::text,i.due_date::text,i.original_amount::text,i.remaining_amount_cache::text remaining_amount,
            i.version_no,greatest(current_date-i.due_date,0)::int days_overdue
          FROM supplier_invoices i JOIN suppliers s ON s.company_id=i.company_id AND s.id=i.supplier_id
          WHERE i.company_id=${actor.companyId} AND i.status='POSTED' AND i.remaining_amount_cache>0
            ${q.supplier_id ? sql`AND i.supplier_id=${q.supplier_id}::uuid` : sql``}
            ${q.branch_id ? sql`AND i.branch_id=${q.branch_id}::uuid` : sql``}
          ORDER BY i.due_date,i.supplier_invoice_no,i.id LIMIT 500`.execute(trx)
      ).rows.filter((r) =>
        this.kernel.access.isContextAllowed(scopes, actor.companyId, r.branch_id),
      );
      const total = rows.reduce((sum, r) => sum + scaled(r.remaining_amount, 2), 0n);
      return json({ items: rows, total_remaining: formatted(total, 2) }) as PurchasingRecord;
    });
  }

  private async row(trx: PurchasingTransaction, companyId: string, id: string, lock = false) {
    const row = (
      await sql<Payment>`SELECT p.id,p.company_id,p.branch_id,p.supplier_id,s.name supplier_name,p.status,
          p.payment_method_id,p.method_type,m.name method_name,p.bank_id,b.name bank_name,p.reference_no,
          p.total_amount::text,p.notes,p.paid_at,p.cash_session_id,p.version_no,p.created_by
        FROM supplier_payments p JOIN suppliers s ON s.company_id=p.company_id AND s.id=p.supplier_id
        JOIN payment_methods m ON m.company_id=p.company_id AND m.id=p.payment_method_id
        LEFT JOIN banks b ON b.company_id=p.company_id AND b.id=p.bank_id
        WHERE p.company_id=${companyId} AND p.id=${id}::uuid ${lock ? sql`FOR UPDATE OF p` : sql``}`.execute(
        trx,
      )
    ).rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Pembayaran supplier tidak ditemukan.');
    return row;
  }

  private async allocations(trx: PurchasingTransaction, companyId: string, id: string) {
    return (
      await sql<Allocation>`SELECT a.id,a.supplier_invoice_id,i.supplier_invoice_no,a.amount::text
        FROM supplier_payment_allocations a JOIN supplier_invoices i ON i.company_id=a.company_id AND i.id=a.supplier_invoice_id
        WHERE a.company_id=${companyId} AND a.supplier_payment_id=${id}::uuid ORDER BY i.due_date,i.id`.execute(
        trx,
      )
    ).rows;
  }

  private async view(trx: PurchasingTransaction, companyId: string, id: string) {
    const row = await this.row(trx, companyId, id);
    return json({
      ...row,
      allocations: await this.allocations(trx, companyId, id),
    }) as PurchasingRecord;
  }

  async detail(actor: ActorContext, rawId: string) {
    const id = uuid.parse(rawId);
    return this.kernel.db.transaction().execute(async (trx) => {
      await this.kernel.authorize(trx, actor, PAYMENT_READ);
      const row = await this.row(trx, actor.companyId, id);
      await this.scope(trx, actor, row.branch_id);
      return this.view(trx, actor.companyId, id);
    });
  }

  /** PUR-14: a draft payment with its allocations; nothing moves yet. */
  async create(actor: ActorContext, key: string, raw: unknown) {
    const input = supplierPaymentSchema.parse(raw);
    z.string().min(1).max(128).parse(key);
    return this.kernel.command(
      actor,
      PAYMENT_CREATE,
      key,
      'supplier_payment.create',
      input,
      async (trx) => {
        await this.kernel.authorize(trx, actor, PAYMENT_CREATE, input.branch_id);
      },
      async (trx) => {
        const supplier = (
          await sql<{
            id: string;
          }>`SELECT id FROM suppliers WHERE company_id=${actor.companyId} AND id=${input.supplier_id}::uuid`.execute(
            trx,
          )
        ).rows[0];
        if (!supplier) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Supplier tidak ditemukan.');
        const method = (
          await sql<{
            method_type: string;
          }>`SELECT method_type FROM payment_methods WHERE company_id=${actor.companyId}
            AND id=${input.payment_method_id}::uuid AND active AND deleted_at IS NULL`.execute(trx)
        ).rows[0];
        if (!method || !['CASH', 'BANK_TRANSFER'].includes(method.method_type))
          throw AppError.validation(
            'payment_method_id',
            'METHOD_UNSUPPORTED',
            'Bayar supplier dengan tunai atau transfer bank.',
          );
        const transfer = method.method_type === 'BANK_TRANSFER';
        if (transfer) {
          if (!input.bank_id || !input.reference_no)
            throw AppError.validation(
              'reference_no',
              'TRANSFER_DETAILS_REQUIRED',
              'Transfer bank perlu rekening toko dan nomor referensi.',
            );
          const bank = (
            await sql<{ id: string }>`SELECT id FROM banks WHERE company_id=${actor.companyId}
              AND id=${input.bank_id}::uuid AND active AND deleted_at IS NULL
              AND (branch_id IS NULL OR branch_id=${input.branch_id}::uuid)`.execute(trx)
          ).rows[0];
          if (!bank)
            throw AppError.validation('bank_id', 'BANK_UNKNOWN', 'Rekening toko tidak ditemukan.');
        } else if (input.bank_id)
          throw AppError.validation('bank_id', 'BANK_NOT_ALLOWED', 'Bayar tunai tanpa rekening.');
        const seen = new Set<string>();
        let total = 0n;
        for (const a of input.allocations) {
          if (seen.has(a.supplier_invoice_id)) conflict('Tagihan yang sama dipilih dua kali.');
          seen.add(a.supplier_invoice_id);
          const amount = scaled(decimal(a.amount, 2, true), 2);
          const invoice = (
            await sql<{
              remaining: string | null;
              status: string;
              supplier_id: string;
              branch_id: string;
            }>`SELECT remaining_amount_cache::text remaining,status,supplier_id,branch_id FROM supplier_invoices
              WHERE company_id=${actor.companyId} AND id=${a.supplier_invoice_id}::uuid`.execute(
              trx,
            )
          ).rows[0];
          if (
            !invoice ||
            invoice.status !== 'POSTED' ||
            invoice.supplier_id !== input.supplier_id ||
            invoice.branch_id !== input.branch_id
          )
            conflict('Tagihan harus sudah dibukukan, dari supplier dan cabang yang sama.');
          if (amount > scaled(invoice.remaining ?? '0', 2))
            conflict('Jumlah bayar melebihi sisa hutang tagihan.');
          total += amount;
        }
        const id = randomUUID();
        await sql`INSERT INTO supplier_payments(id,company_id,branch_id,supplier_id,payment_method_id,method_type,
            bank_id,reference_no,total_amount,notes,created_by)
          VALUES(${id},${actor.companyId},${input.branch_id}::uuid,${input.supplier_id}::uuid,
            ${input.payment_method_id}::uuid,${method.method_type},${transfer ? input.bank_id! : null}::uuid,
            ${transfer ? input.reference_no! : null},${formatted(total, 2)}::numeric,${input.notes ?? null},
            ${actor.userId})`.execute(trx);
        for (const a of input.allocations)
          await sql`INSERT INTO supplier_payment_allocations(id,company_id,supplier_payment_id,supplier_invoice_id,amount)
            VALUES(${randomUUID()},${actor.companyId},${id}::uuid,${a.supplier_invoice_id}::uuid,
              ${decimal(a.amount, 2, true)}::numeric)`.execute(trx);
        const result = await this.view(trx, actor.companyId, id);
        await this.kernel.evidence(
          trx,
          actor,
          'supplier_payment',
          id,
          'supplier.payment.drafted',
          result,
          input.branch_id,
        );
        return result;
      },
    );
  }

  /** PUR-15: post once; payable, invoice caches and money move together. */
  async post(actor: ActorContext, rawId: string, key: string, expectedVersion: number) {
    const id = uuid.parse(rawId);
    z.string().min(1).max(128).parse(key);
    try {
      return await this.kernel.command(
        actor,
        PAYMENT_POST,
        key,
        'supplier_payment.post',
        { id, expectedVersion },
        async (trx) => {
          const row = await this.row(trx, actor.companyId, id);
          await this.kernel.authorize(trx, actor, PAYMENT_POST, row.branch_id);
        },
        async (trx) => {
          const row = await this.row(trx, actor.companyId, id, true);
          if (row.version_no !== expectedVersion)
            throw new AppError(409, 'VERSION_CONFLICT', 'Pembayaran sudah berubah; muat ulang.');
          if (row.status !== 'DRAFT') conflict('Pembayaran ini sudah dibukukan atau dibatalkan.');
          const allocations = await this.allocations(trx, actor.companyId, id);
          const at = (
            await sql<{ at: Date }>`SELECT clock_timestamp() AS "at"`.execute(trx)
          ).rows[0]!.at.toISOString();
          const posting = randomUUID();
          // Lock invoices in id order, then re-check what is still owed.
          for (const [index, a] of [...allocations]
            .sort((x, y) => x.supplier_invoice_id.localeCompare(y.supplier_invoice_id))
            .entries()) {
            const invoice = (
              await sql<{
                paid: string;
                remaining: string;
                status: string;
              }>`SELECT paid_amount_cache::text paid,remaining_amount_cache::text remaining,status
                FROM supplier_invoices WHERE company_id=${actor.companyId} AND id=${a.supplier_invoice_id}::uuid
                FOR UPDATE`.execute(trx)
            ).rows[0]!;
            if (invoice.status !== 'POSTED' || scaled(a.amount, 2) > scaled(invoice.remaining, 2))
              conflict(
                `Sisa hutang tagihan ${a.supplier_invoice_no} sudah berubah; buat pembayaran baru.`,
              );
            await sql`INSERT INTO payable_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
                supplier_id,supplier_invoice_id,supplier_payment_allocation_id,entry_type,amount_delta,
                reference_type,reference_id)
              VALUES(${randomUUID()},${actor.companyId},${posting},${index + 1},${at}::timestamptz,${actor.userId},
                ${row.supplier_id}::uuid,${a.supplier_invoice_id}::uuid,${a.id}::uuid,'PAYMENT',
                -${a.amount}::numeric,'supplier_payment',${id}::uuid)`.execute(trx);
            await sql`UPDATE supplier_invoices SET version_no=version_no+1,
                paid_amount_cache=${formatted(scaled(invoice.paid, 2) + scaled(a.amount, 2), 2)}::numeric,
                remaining_amount_cache=${formatted(scaled(invoice.remaining, 2) - scaled(a.amount, 2), 2)}::numeric
              WHERE company_id=${actor.companyId} AND id=${a.supplier_invoice_id}::uuid`.execute(
              trx,
            );
          }
          let drawer: { id: string; document_no: string } | null = null,
            cashPosting: string | null = null;
          if (row.method_type === 'CASH') {
            const drawers = (
              await sql<{
                id: string;
                document_no: string;
                expected: string;
              }>`SELECT id,document_no,expected_amount_cache::text expected FROM cash_sessions
                WHERE company_id=${actor.companyId} AND branch_id=${row.branch_id}::uuid
                  AND cashier_id=${actor.userId} AND status='OPEN' ORDER BY id FOR UPDATE`.execute(
                trx,
              )
            ).rows;
            if (drawers.length !== 1)
              conflict('Buka laci kas Anda di cabang ini untuk membayar supplier secara tunai.');
            const d = drawers[0]!;
            if (scaled(d.expected, 2) < scaled(row.total_amount, 2))
              conflict('Uang di laci kas tidak cukup untuk pembayaran ini.');
            cashPosting = randomUUID();
            drawer = { id: d.id, document_no: d.document_no };
            await sql`INSERT INTO cash_movements(id,company_id,posting_id,sequence_no,occurred_at,created_by,
                cash_session_id,movement_type,amount_delta,reference_type,reference_id)
              VALUES(${randomUUID()},${actor.companyId},${cashPosting},1,${at}::timestamptz,${actor.userId},
                ${d.id}::uuid,'SUPPLIER_PAYMENT',-${row.total_amount}::numeric,'supplier_payment',${id}::uuid)`.execute(
              trx,
            );
            await sql`UPDATE cash_sessions SET expected_amount_cache=${formatted(scaled(d.expected, 2) - scaled(row.total_amount, 2), 2)}::numeric,
                version_no=version_no+1,updated_at=${at}::timestamptz,updated_by=${actor.userId}
              WHERE company_id=${actor.companyId} AND id=${d.id}::uuid`.execute(trx);
          }
          await sql`UPDATE supplier_payments SET status='POSTED',version_no=version_no+1,paid_at=${at}::timestamptz,
              cash_session_id=${drawer?.id ?? null}::uuid,cash_posting_id=${cashPosting}::uuid,
              payable_posting_id=${posting}::uuid,posted_by=${actor.userId}::uuid,post_txid=txid_current()
            WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(trx);
          const result = {
            ...(await this.view(trx, actor.companyId, id)),
            drawer: drawer ? json(drawer) : null,
          } as PurchasingRecord;
          await this.kernel.evidence(
            trx,
            actor,
            'supplier_payment',
            id,
            'supplier.payment.posted',
            result,
            row.branch_id,
          );
          return result;
        },
      );
    } catch (error) {
      const e = error as { code?: string; constraint?: string };
      if (e.code === '23505' && e.constraint === 'supplier_payments_reference_uq')
        conflict('Nomor referensi transfer ini sudah dipakai untuk rekening yang sama.');
      if (e.code === '55P03' || e.code === '40001' || e.code === '40P01')
        throw new AppError(409, 'STATE_CONFLICT', 'Sedang diproses bersamaan; coba lagi.', true);
      throw error;
    }
  }
}
