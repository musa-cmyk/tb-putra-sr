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
import { CashPaymentPostService } from './cash-payment-post.service.js';

// DEP-01 (Owner 2026-12-06, deposit recommendation 1; BR-05.08, PAY-09): a registered customer
// leaves money with the store at the counter. The method must be enabled at the selected counter
// (approved context). Cash goes into the cashier's own open drawer at that counter; transfer/QRIS
// needs its reference. One immutable TOPUP entry per top-up; the balance never goes negative.

type Trx = Transaction<DatabaseSchema>;
export const DEPOSIT_READ = 'finance.deposit.read';
export const DEPOSIT_TOPUP = 'finance.deposit.topup';
export const DEPOSIT_APPLY = 'finance.deposit.apply';
const TOPUP_TYPES = ['CASH', 'BANK_TRANSFER', 'QRIS'] as const;

const uuid = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu,
    'ID tidak valid',
  );
export const depositTopupSchema = z
  .object({
    payment_method_id: uuid,
    amount: z
      .string()
      .regex(/^\d{1,15}(?:\.\d{1,2})?$/u, 'Jumlah tidak valid')
      .refine((v) => Number(v) > 0, 'Jumlah harus lebih dari nol'),
    bank_id: uuid.nullable().optional(),
    reference_no: z
      .string()
      .transform((v) => v.normalize('NFC').trim())
      .pipe(z.string().min(1).max(160))
      .nullable()
      .optional(),
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .strict();
export const depositApplySchema = z
  .object({
    sales_invoice_id: uuid,
    amount: z
      .string()
      .regex(/^\d{1,15}(?:\.\d{1,2})?$/u, 'Jumlah tidak valid')
      .refine((v) => Number(v) > 0, 'Jumlah harus lebih dari nol'),
  })
  .strict();
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;
const record = (value: object) => JSON.parse(JSON.stringify(value)) as Record<string, JsonValue>;
const conflict = (message: string, retryable = false) =>
  new AppError(409, 'STATE_CONFLICT', message, retryable);
const cents = (v: string) => {
  const [whole, fraction = ''] = v.split('.');
  return BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
};
const money = (c: bigint) => `${c / 100n}.${(c % 100n).toString().padStart(2, '0')}`;

@Injectable()
export class CustomerDepositService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AccessPolicyService) private readonly access: AccessPolicyService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(IdempotencyService) private readonly idempotency: IdempotencyService,
    @Inject(CashPaymentPostService) private readonly cash: CashPaymentPostService,
  ) {}

  private async customer(trx: Trx, companyId: string, id: string, lock = false) {
    const row = (
      await sql<{ id: string; name: string; active: boolean }>`SELECT id,name,active FROM customers
        WHERE company_id=${companyId} AND id=${id}::uuid AND deleted_at IS NULL
        ${lock ? sql`FOR UPDATE` : sql``}`.execute(trx)
    ).rows[0];
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Pelanggan tidak ditemukan.');
    return row;
  }

  async balance(trx: Trx, companyId: string, customerId: string) {
    return (
      await sql<{
        b: string;
      }>`SELECT coalesce(sum(amount_delta),0)::numeric(19,2)::text b FROM customer_deposit_ledger
        WHERE company_id=${companyId} AND customer_id=${customerId}::uuid`.execute(trx)
    ).rows[0]!.b;
  }

  /** PAY-09: the customer's deposit balance and latest 50 entries. */
  async read(actor: ActorContext, rawId: string) {
    const id = uuid.parse(rawId);
    return this.db.transaction().execute(async (trx) => {
      if (!(await this.access.hasPermission(actor, DEPOSIT_READ, trx)))
        throw new AppError(403, 'FORBIDDEN', 'Izin melihat deposit diperlukan.');
      const customer = await this.customer(trx, actor.companyId, id);
      const entries = (
        await sql<{
          id: string;
          occurred_at: string;
          entry_type: string;
          amount_delta: string;
          reference_type: string;
          reference_id: string;
          method_type: string | null;
          reference_no: string | null;
        }>`SELECT l.id,l.occurred_at,l.entry_type,l.amount_delta::text,l.reference_type,l.reference_id,
            t.method_type,t.reference_no
          FROM customer_deposit_ledger l
          LEFT JOIN customer_deposit_topups t ON t.company_id=l.company_id AND l.reference_type='customer_deposit_topup'
            AND t.id=l.reference_id
          WHERE l.company_id=${actor.companyId} AND l.customer_id=${id}::uuid
          ORDER BY l.occurred_at DESC,l.posting_id,l.sequence_no LIMIT 50`.execute(trx)
      ).rows;
      return json({
        customer_id: customer.id,
        customer_name: customer.name,
        balance: await this.balance(trx, actor.companyId, id),
        entries,
      });
    });
  }

  /** DEP-01: one posted top-up at the selected counter. */
  async topup(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const customerId = uuid.parse(rawId),
      input = depositTopupSchema.parse(raw);
    z.string().min(1).max(128).parse(key);
    try {
      return await this.db.transaction().execute(async (trx) => {
        const auth = await this.cash.authority(trx, actor, 'payment.receipt.create');
        if (!(await this.access.hasPermission(actor, DEPOSIT_TOPUP, trx)))
          throw new AppError(403, 'FORBIDDEN', 'Izin menerima setoran deposit diperlukan.');
        const branch = auth.selected_branch_id,
          counter = auth.selected_counter_id;
        if (!branch || !counter) throw conflict('Pilih cabang dan loket dulu.');
        if (!this.access.isContextAllowed(auth.scopes, actor.companyId, branch, null, counter))
          throw new AppError(403, 'SCOPE_FORBIDDEN', 'Loket ini di luar akses Anda.');
        const customer = await this.customer(trx, actor.companyId, customerId, true);
        const claim = await this.idempotency.claim(trx, {
          companyId: actor.companyId,
          actorId: actor.userId,
          scope: 'finance.deposit.topup',
          key,
          requestHash: this.idempotency.requestHash({ customerId, input, actor: actor.userId }),
        });
        if (claim.replay) return claim.responseJson;
        if (!customer.active) throw conflict('Pelanggan ini tidak aktif.');
        const method = (
          await sql<{ method_type: string; name: string }>`SELECT m.method_type,m.name
            FROM payment_methods m JOIN payment_method_contexts c ON c.company_id=m.company_id AND c.payment_method_id=m.id
            WHERE m.company_id=${actor.companyId} AND m.id=${input.payment_method_id}::uuid AND m.active
              AND m.deleted_at IS NULL AND c.active AND c.direct_post_enabled AND c.branch_id=${branch}::uuid
              AND c.counter_id=${counter}::uuid AND c.effective_from<=clock_timestamp()
              AND (c.effective_to IS NULL OR c.effective_to>clock_timestamp())
            FOR SHARE OF m,c`.execute(trx)
        ).rows[0];
        if (!method || !(TOPUP_TYPES as readonly string[]).includes(method.method_type))
          throw AppError.validation(
            'payment_method_id',
            'METHOD_UNAVAILABLE',
            'Cara bayar ini tidak aktif di loket ini untuk setoran deposit.',
          );
        const isCash = method.method_type === 'CASH';
        if (isCash && (input.bank_id || input.reference_no))
          throw AppError.validation(
            'reference_no',
            'CASH_NO_REFERENCE',
            'Setoran tunai tanpa referensi.',
          );
        if (!isCash && !input.reference_no)
          throw AppError.validation(
            'reference_no',
            'REFERENCE_REQUIRED',
            'Nomor referensi transfer/QRIS wajib diisi.',
          );
        if (input.bank_id) {
          const bank = (
            await sql<{ id: string }>`SELECT id FROM banks WHERE company_id=${actor.companyId}
              AND id=${input.bank_id}::uuid AND active AND deleted_at IS NULL
              AND (branch_id IS NULL OR branch_id=${branch}::uuid)`.execute(trx)
          ).rows[0];
          if (!bank)
            throw AppError.validation('bank_id', 'BANK_UNKNOWN', 'Rekening toko tidak ditemukan.');
        }
        const amount = money(cents(input.amount));
        const at = (
          await sql<{ at: Date }>`SELECT clock_timestamp() AS "at"`.execute(trx)
        ).rows[0]!.at.toISOString();
        const id = randomUUID(),
          depositPosting = randomUUID();
        let drawer: { id: string; document_no: string } | null = null,
          cashPosting: string | null = null;
        if (isCash) {
          const drawers = (
            await sql<{
              id: string;
              document_no: string;
              expected: string;
            }>`SELECT id,document_no,expected_amount_cache::text expected FROM cash_sessions
              WHERE company_id=${actor.companyId} AND branch_id=${branch}::uuid AND counter_id=${counter}::uuid
                AND cashier_id=${actor.userId} AND status='OPEN' ORDER BY id FOR UPDATE`.execute(
              trx,
            )
          ).rows;
          if (drawers.length !== 1)
            throw conflict('Buka laci kas Anda di loket ini untuk menerima setoran tunai.');
          const d = drawers[0]!;
          drawer = { id: d.id, document_no: d.document_no };
          cashPosting = randomUUID();
          await sql`INSERT INTO cash_movements(id,company_id,posting_id,sequence_no,occurred_at,created_by,
              cash_session_id,movement_type,amount_delta,reference_type,reference_id)
            VALUES(${randomUUID()},${actor.companyId},${cashPosting},1,${at}::timestamptz,${actor.userId},
              ${d.id}::uuid,'DEPOSIT_TOPUP',${amount}::numeric,'customer_deposit_topup',${id}::uuid)`.execute(
            trx,
          );
          await sql`UPDATE cash_sessions SET expected_amount_cache=${money(cents(d.expected) + cents(amount))}::numeric,
              version_no=version_no+1,updated_at=${at}::timestamptz,updated_by=${actor.userId}
            WHERE company_id=${actor.companyId} AND id=${d.id}::uuid`.execute(trx);
        }
        await sql`INSERT INTO customer_deposit_topups(id,company_id,branch_id,counter_id,customer_id,payment_method_id,
            method_type,bank_id,reference_no,amount,notes,cash_session_id,cash_posting_id,deposit_posting_id,
            received_at,received_by)
          VALUES(${id},${actor.companyId},${branch}::uuid,${counter}::uuid,${customerId}::uuid,
            ${input.payment_method_id}::uuid,${method.method_type},${input.bank_id ?? null}::uuid,
            ${isCash ? null : input.reference_no!},${amount}::numeric,${input.notes ?? null},
            ${drawer?.id ?? null}::uuid,${cashPosting}::uuid,${depositPosting}::uuid,${at}::timestamptz,
            ${actor.userId})`.execute(trx);
        await sql`INSERT INTO customer_deposit_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
            customer_id,entry_type,amount_delta,reference_type,reference_id)
          VALUES(${randomUUID()},${actor.companyId},${depositPosting}::uuid,1,${at}::timestamptz,${actor.userId},
            ${customerId}::uuid,'TOPUP',${amount}::numeric,'customer_deposit_topup',${id}::uuid)`.execute(
          trx,
        );
        const result = {
          id,
          customer_id: customerId,
          customer_name: customer.name,
          amount,
          method_type: method.method_type,
          method_name: method.name,
          reference_no: isCash ? null : input.reference_no!,
          drawer,
          received_at: at,
          balance: await this.balance(trx, actor.companyId, customerId),
        };
        await this.audit.append(trx, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          action: 'finance.deposit.topped_up',
          entityType: 'customer',
          entityId: customerId,
          requestId: actor.requestId,
          branchId: branch,
          before: null,
          after: record(result),
        });
        await this.outbox.append(trx, {
          companyId: actor.companyId,
          aggregateType: 'customer',
          aggregateId: customerId,
          eventType: 'finance.deposit.topped_up',
          requestId: actor.requestId,
          payload: record(result),
        });
        await this.idempotency.complete(trx, {
          id: claim.id,
          actorId: actor.userId,
          responseCode: 201,
          responseJson: json(result),
          resourceType: 'customer_deposit_topup',
          resourceId: id,
        });
        return json(result);
      });
    } catch (error) {
      const e = error as { code?: string; constraint?: string };
      if (e.code === '23505' && e.constraint === 'customer_deposit_topups_reference_uq')
        throw conflict('Nomor referensi ini sudah dipakai untuk setoran lain.');
      if (e.code === '55P03' || e.code === '40001' || e.code === '40P01')
        throw conflict('Sedang diproses bersamaan; coba lagi.', true);
      throw error;
    }
  }

  /** DEP-02: pay (part of) a posted invoice of the same customer with deposit money. */
  async apply(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const customerId = uuid.parse(rawId),
      input = depositApplySchema.parse(raw);
    z.string().min(1).max(128).parse(key);
    try {
      return await this.db.transaction().execute(async (trx) => {
        if (!(await this.access.hasPermission(actor, DEPOSIT_APPLY, trx)))
          throw new AppError(403, 'FORBIDDEN', 'Izin membayar dengan deposit diperlukan.');
        const scopes = await this.access.scopes(actor, trx);
        const customer = await this.customer(trx, actor.companyId, customerId, true);
        const invoice = (
          await sql<{
            id: string;
            document_no: string;
            branch_id: string;
            customer_id: string | null;
            status: string;
            paid: string;
            remaining: string;
            original: string;
          }>`SELECT id,document_no,branch_id,customer_id,status,paid_amount_cache::text paid,
              remaining_amount_cache::text remaining,original_amount::text original
            FROM sales_invoices WHERE company_id=${actor.companyId} AND id=${input.sales_invoice_id}::uuid
            FOR UPDATE`.execute(trx)
        ).rows[0];
        if (
          !invoice ||
          invoice.customer_id !== customerId ||
          !this.access.isContextAllowed(scopes, actor.companyId, invoice.branch_id)
        )
          throw new AppError(404, 'NOT_FOUND', 'Faktur pelanggan ini tidak ditemukan.');
        const claim = await this.idempotency.claim(trx, {
          companyId: actor.companyId,
          actorId: actor.userId,
          scope: 'finance.deposit.apply',
          key,
          requestHash: this.idempotency.requestHash({ customerId, input, actor: actor.userId }),
        });
        if (claim.replay) return claim.responseJson;
        if (!['POSTED', 'LOCKED'].includes(invoice.status))
          throw conflict('Faktur ini belum dibukukan atau sudah dibatalkan.');
        const amount = cents(input.amount),
          owed = cents(invoice.remaining),
          balance = cents(await this.balance(trx, actor.companyId, customerId));
        if (amount > owed) throw conflict('Jumlah melebihi sisa utang faktur.');
        if (amount > balance) throw conflict('Saldo deposit tidak cukup.');
        const at = (
          await sql<{ at: Date }>`SELECT clock_timestamp() AS "at"`.execute(trx)
        ).rows[0]!.at.toISOString();
        const id = randomUUID(),
          depositPosting = randomUUID(),
          receivablePosting = randomUUID();
        await sql`INSERT INTO customer_deposit_applications(id,company_id,branch_id,customer_id,sales_invoice_id,amount,
            invoice_remaining_before,deposit_posting_id,receivable_posting_id,applied_at,applied_by)
          VALUES(${id},${actor.companyId},${invoice.branch_id}::uuid,${customerId}::uuid,${invoice.id}::uuid,
            ${money(amount)}::numeric,${invoice.remaining}::numeric,${depositPosting}::uuid,
            ${receivablePosting}::uuid,${at}::timestamptz,${actor.userId})`.execute(trx);
        await sql`INSERT INTO customer_deposit_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
            customer_id,entry_type,amount_delta,reference_type,reference_id)
          VALUES(${randomUUID()},${actor.companyId},${depositPosting}::uuid,1,${at}::timestamptz,${actor.userId},
            ${customerId}::uuid,'APPLY',-${money(amount)}::numeric,'customer_deposit_application',${id}::uuid)`.execute(
          trx,
        );
        await sql`INSERT INTO receivable_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
            customer_id,sales_invoice_id,entry_type,amount_delta,reference_type,reference_id)
          VALUES(${randomUUID()},${actor.companyId},${receivablePosting}::uuid,1,${at}::timestamptz,${actor.userId},
            ${customerId}::uuid,${invoice.id}::uuid,'DEPOSIT_APPLY',-${money(amount)}::numeric,
            'customer_deposit_application',${id}::uuid)`.execute(trx);
        const remaining = money(owed - amount);
        await sql`UPDATE sales_invoices SET paid_amount_cache=${money(cents(invoice.paid) + amount)}::numeric,
            remaining_amount_cache=${remaining}::numeric,
            payment_status=${remaining === '0.00' ? 'PAID' : 'PARTIAL'},updated_at=${at}::timestamptz,
            updated_by=${actor.userId},version_no=version_no+1
          WHERE company_id=${actor.companyId} AND id=${invoice.id}::uuid`.execute(trx);
        const result = {
          id,
          customer_id: customerId,
          customer_name: customer.name,
          invoice_no: invoice.document_no,
          amount: money(amount),
          invoice_remaining: remaining,
          balance: money(balance - amount),
          applied_at: at,
        };
        await this.audit.append(trx, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          action: 'finance.deposit.applied',
          entityType: 'sales_invoice',
          entityId: invoice.id,
          requestId: actor.requestId,
          branchId: invoice.branch_id,
          before: record({ remaining: invoice.remaining, deposit: money(balance) }),
          after: record(result),
        });
        await this.outbox.append(trx, {
          companyId: actor.companyId,
          aggregateType: 'customer',
          aggregateId: customerId,
          eventType: 'finance.deposit.applied',
          requestId: actor.requestId,
          payload: record(result),
        });
        await this.idempotency.complete(trx, {
          id: claim.id,
          actorId: actor.userId,
          responseCode: 201,
          responseJson: json(result),
          resourceType: 'customer_deposit_application',
          resourceId: id,
        });
        return json(result);
      });
    } catch (error) {
      const e = error as { code?: string };
      if (e.code === '55P03' || e.code === '40001' || e.code === '40P01')
        throw conflict('Sedang diproses bersamaan; coba lagi.', true);
      throw error;
    }
  }
}
