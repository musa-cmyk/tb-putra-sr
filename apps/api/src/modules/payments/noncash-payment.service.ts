import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { DocumentNumberService } from '../purchasing/document-number.service.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';
import { money, positiveMoney, uuid } from './cash-payment-contract.js';
import { CashPaymentPostService } from './cash-payment-post.service.js';

// PAY-NC-01b (Owner decision 2026-11-22, NC-01 "kasir langsung lunas"; Lock API PAY-02 create and
// PAY-05 post; BR-05.01, BR-05.03, BR-05.07, BR-05.11). The cashier records one bank-transfer or
// static-QRIS payment for one posted invoice with its reference and posts it directly; no drawer,
// no cash movement. The method must be enabled at the counter (approved context); a reference pays
// once per method; a non-cash payment never exceeds what the invoice still owes. Migration 000079
// re-checks every effect at commit.

type Trx = Transaction<DatabaseSchema>;
export const NONCASH_METHOD_TYPES = ['BANK_TRANSFER', 'QRIS'] as const;
type NonCashType = (typeof NONCASH_METHOD_TYPES)[number];

const code = z
  .string()
  .min(1)
  .max(64)
  .refine((v) => v.trim() === v && v.length > 0);
export const noncashCreateSchema = z
  .object({
    invoice_document_no: code,
    payment_method_code: z.string().trim().min(1).max(32),
    amount: positiveMoney,
    reference_no: z
      .string()
      .transform((v) => v.normalize('NFC').trim().replace(/\s+/gu, ' '))
      .pipe(z.string().min(3).max(160)),
    bank_id: uuid.nullable().optional(),
  })
  .strict();
export const noncashPostSchema = z
  .object({ expected_version: z.number().int().positive().max(2147483647) })
  .strict();
/** The body of PAY-02 decides the slice: a cash tender carries tendered/change amounts. */
export const isNonCashCreateBody = (body: unknown) =>
  !!body && typeof body === 'object' && !('tendered_amount' in body) && !('change_amount' in body);
export const referenceKey = (reference: string) => reference.replace(/\s+/gu, '').toUpperCase();

export type NonCashReceipt = {
  id: string;
  kind: 'NONCASH';
  document_no: string;
  status: string;
  version_no: number;
  branch_id: string;
  counter_id: string;
  customer_id: string;
  total_amount: string;
  method: { id: string; code: string; name: string; type: NonCashType };
  bank: { id: string; code: string; name: string } | null;
  reference_no: string;
  invoice: {
    id: string;
    document_no: string;
    original_amount: string;
    remaining_amount: string;
  };
  posting: { id: string; posted_at: string } | null;
  permitted_actions: 'post'[];
};

const conflict = (message: string) => new AppError(409, 'STATE_CONFLICT', message, false);
const unavailable = (message: string) => new AppError(409, 'DEPENDENCY_UNAVAILABLE', message);
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));

@Injectable()
export class NonCashPaymentService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly numbers: DocumentNumberService,
    private readonly cash: CashPaymentPostService,
  ) {}

  private async run<T>(work: (trx: Trx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        // The allocation and receivable writers require read committed (000059/000060).
        return await this.db.transaction().setIsolationLevel('read committed').execute(work);
      } catch (error) {
        const e = error as { code?: string; constraint?: string };
        if (attempt < 2 && e.code === '23505' && e.constraint === 'idempotency_keys_scope_key_uq')
          continue;
        if (e.code === '23505' && e.constraint?.includes('reference_key'))
          throw AppError.validation(
            'reference_no',
            'REFERENCE_ALREADY_USED',
            'Nomor referensi ini sudah dipakai untuk pembayaran lain dengan metode yang sama.',
          );
        if (e.code === '55P03' || e.code === '40P01' || e.code === '40001')
          throw new AppError(409, 'STATE_CONFLICT', 'Data sedang dipakai; coba lagi.', true);
        throw error;
      }
    }
  }

  /** True when the receipt was created by this slice (dispatch for PAY-03/PAY-05). */
  async owns(actor: ActorContext, receiptId: string) {
    const id = uuid.safeParse(receiptId);
    if (!id.success) return false;
    const found = await sql`SELECT 1 FROM payment_noncash_drafts
      WHERE company_id=${actor.companyId}::uuid AND payment_receipt_id=${id.data}::uuid`.execute(
      this.db,
    );
    return found.rows.length === 1;
  }

  private async counterAuthority(
    trx: Trx,
    actor: ActorContext,
    permission: 'payment.receipt.create' | 'payment.receipt.post' | 'payment.receipt.read',
  ) {
    const auth = await this.cash.authority(trx, actor, permission);
    const branch = auth.selected_branch_id,
      counter = auth.selected_counter_id;
    if (!branch || !counter) throw conflict('Pilih cabang dan loket dulu.');
    if (!this.access.isContextAllowed(auth.scopes, actor.companyId, branch, null, counter))
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Loket ini di luar akses Anda.');
    return { branch, counter };
  }

  /** The method must be a non-cash type enabled at this counter now (approved context). */
  private async counterMethod(
    trx: Trx,
    actor: ActorContext,
    methodId: string,
    branch: string,
    counter: string,
  ) {
    const found = (
      await sql<{
        context_id: string;
        context_version: number;
        method_version: number;
        method_type: string;
        requires_reference: boolean;
        creates_deposit: boolean;
        creates_receivable: boolean;
      }>`SELECT c.id context_id,c.version_no context_version,m.version_no method_version,m.method_type,
          m.requires_reference,m.creates_deposit,m.creates_receivable
        FROM payment_methods m JOIN payment_method_contexts c ON c.company_id=m.company_id AND c.payment_method_id=m.id
        WHERE m.company_id=${actor.companyId}::uuid AND m.id=${methodId}::uuid AND m.active AND m.deleted_at IS NULL
          AND c.active AND c.direct_post_enabled AND c.branch_id=${branch}::uuid AND c.counter_id=${counter}::uuid
          AND c.effective_from<=clock_timestamp() AND (c.effective_to IS NULL OR c.effective_to>clock_timestamp())
        FOR SHARE OF m,c NOWAIT`.execute(trx)
    ).rows;
    const row = found[0];
    if (
      found.length !== 1 ||
      !row ||
      !(NONCASH_METHOD_TYPES as readonly string[]).includes(row.method_type) ||
      row.creates_deposit ||
      row.creates_receivable
    )
      throw unavailable('Metode bayar ini belum diaktifkan di loket ini.');
    return { ...row, method_type: row.method_type as NonCashType };
  }

  async create(actor: ActorContext, key: string, body: unknown): Promise<NonCashReceipt> {
    z.string().min(1).max(128).parse(key);
    const input = noncashCreateSchema.parse(body);
    const refKey = referenceKey(input.reference_no);
    return this.run(async (trx) => {
      const { branch, counter } = await this.counterAuthority(trx, actor, 'payment.receipt.create');
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'payment.receipt.create',
        key,
        requestHash: this.idempotency.requestHash({ actor: actor.userId, kind: 'NONCASH', input }),
      });
      if (claim.replay) {
        if (claim.resourceType !== 'payment_receipt' || !claim.resourceId)
          throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Kunci terikat pada permintaan lain.');
        return this.load(trx, actor, claim.resourceId);
      }
      const master = (
        await sql<{
          id: string;
          code: string;
          name: string;
        }>`SELECT id,code,name FROM payment_methods
          WHERE company_id=${actor.companyId}::uuid AND code=${input.payment_method_code.toUpperCase()}
            AND active AND deleted_at IS NULL FOR SHARE NOWAIT`.execute(trx)
      ).rows[0];
      if (!master) throw unavailable('Metode bayar tidak ditemukan atau tidak aktif.');
      const method = await this.counterMethod(trx, actor, master.id, branch, counter);
      let bankId: string | null = null;
      if (method.method_type === 'BANK_TRANSFER') {
        if (!input.bank_id)
          throw AppError.validation('bank_id', 'REQUIRED', 'Pilih rekening tujuan transfer.');
        const bank = (
          await sql<{ id: string }>`SELECT id FROM banks WHERE company_id=${actor.companyId}::uuid
            AND id=${input.bank_id}::uuid AND active AND deleted_at IS NULL
            AND (branch_id IS NULL OR branch_id=${branch}::uuid) FOR SHARE NOWAIT`.execute(trx)
        ).rows[0];
        if (!bank)
          throw AppError.validation('bank_id', 'NOT_AVAILABLE', 'Rekening tujuan tidak tersedia.');
        bankId = bank.id;
      } else if (input.bank_id)
        throw AppError.validation('bank_id', 'NOT_ALLOWED', 'QRIS tidak memakai rekening tujuan.');
      // A reference pays once per method: posted (witness) or still waiting as a draft.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`noncash-ref:${actor.companyId}:${master.id}:${refKey}`},0))`.execute(
        trx,
      );
      const used = await sql`SELECT 1 FROM payment_noncash_drafts d
          JOIN payment_receipts r ON r.company_id=d.company_id AND r.id=d.payment_receipt_id
        WHERE d.company_id=${actor.companyId}::uuid AND d.payment_method_id=${master.id}::uuid
          AND d.reference_key=${refKey} AND r.status<>'FAILED' LIMIT 1`.execute(trx);
      if (used.rows.length)
        throw AppError.validation(
          'reference_no',
          'REFERENCE_ALREADY_USED',
          'Nomor referensi ini sudah dipakai untuk pembayaran lain dengan metode yang sama.',
        );
      const inv = (
        await sql<{
          id: string;
          customer_id: string;
          version_no: number;
          original_amount: string;
          remaining_amount_cache: string;
        }>`SELECT id,customer_id,version_no,original_amount::text,remaining_amount_cache::text FROM sales_invoices
          WHERE company_id=${actor.companyId}::uuid AND branch_id=${branch}::uuid
            AND document_no=${input.invoice_document_no} AND status IN ('POSTED','LOCKED')
            AND customer_id IS NOT NULL FOR UPDATE NOWAIT`.execute(trx)
      ).rows[0];
      if (!inv)
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Faktur tidak ditemukan di cabang ini.');
      const balance = (
        await sql<{
          balance: string | null;
        }>`SELECT sum(amount_delta)::text balance FROM receivable_ledger
          WHERE company_id=${actor.companyId}::uuid AND sales_invoice_id=${inv.id}::uuid`.execute(
          trx,
        )
      ).rows[0]?.balance;
      if (balance === null || balance === undefined || balance !== inv.remaining_amount_cache)
        throw unavailable('Saldo faktur tidak bisa dipastikan.');
      // BR-05.03: non-cash may not exceed what is still owed.
      if (scaled(input.amount, 2) > scaled(balance, 2))
        throw AppError.validation(
          'amount',
          'INVOICE_OVERALLOCATED',
          'Jumlah melebihi sisa tagihan faktur.',
        );
      const id = randomUUID(),
        line = randomUUID();
      const number = await this.numbers.allocate(trx, actor, branch, 'PAYMENT_RECEIPT', id);
      const at = (await sql<{ at: Date }>`SELECT clock_timestamp() AS "at"`.execute(trx)).rows[0]!
        .at;
      await sql`INSERT INTO payment_receipts(id,company_id,branch_id,document_no,status,customer_id,received_at,
          total_amount,unallocated_amount_cache,cash_session_id,external_reference,created_by,updated_by)
        VALUES(${id},${actor.companyId},${branch},${number},'DRAFT',${inv.customer_id},${at},
          ${input.amount}::numeric,${input.amount}::numeric,NULL,${input.reference_no},${actor.userId},${actor.userId})`.execute(
        trx,
      );
      await sql`INSERT INTO payment_lines(id,company_id,line_no,payment_receipt_id,payment_method_id,bank_id,amount,
          reference_no,settlement_status)
        VALUES(${line},${actor.companyId},1,${id},${master.id},${bankId}::uuid,${input.amount}::numeric,
          ${input.reference_no},'UNSETTLED')`.execute(trx);
      const version = (
        await sql<{ version_no: number }>`SELECT version_no FROM payment_receipts
          WHERE company_id=${actor.companyId}::uuid AND id=${id}::uuid`.execute(trx)
      ).rows[0]!.version_no;
      await sql`INSERT INTO payment_noncash_drafts(company_id,payment_receipt_id,payment_line_id,sales_invoice_id,
          invoice_version_no,receipt_version_no,counter_id,payment_method_id,method_type,method_version,
          context_id,context_version,bank_id,amount,reference_no,reference_key,created_by)
        VALUES(${actor.companyId},${id},${line},${inv.id},${inv.version_no},${version},${counter}::uuid,
          ${master.id},${method.method_type},${method.method_version},${method.context_id},
          ${method.context_version},${bankId}::uuid,${input.amount}::numeric,${input.reference_no},${refKey},
          ${actor.userId})`.execute(trx);
      const result = await this.load(trx, actor, id);
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'payment.receipt.created',
        entityType: 'payment_receipt',
        entityId: id,
        branchId: branch,
        requestId: actor.requestId,
        after: result as unknown as JsonValue,
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'payment_receipt',
        aggregateId: id,
        eventType: 'payment.receipt.created',
        requestId: actor.requestId,
        payload: { resource_id: id, kind: 'NONCASH', method_type: method.method_type },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: result as unknown as JsonValue,
        resourceType: 'payment_receipt',
        resourceId: id,
      });
      return result;
    });
  }

  async post(
    actor: ActorContext,
    key: string,
    receiptId: string,
    body: unknown,
  ): Promise<NonCashReceipt> {
    z.string().min(1).max(128).parse(key);
    const id = uuid.parse(receiptId),
      input = noncashPostSchema.parse(body);
    return this.run(async (trx) => {
      const { branch, counter } = await this.counterAuthority(trx, actor, 'payment.receipt.post');
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'payment.receipt.post',
        key,
        requestHash: this.idempotency.requestHash({ actor: actor.userId, id, input }),
      });
      if (claim.replay) {
        if (claim.resourceId !== id)
          throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Kunci terikat pada struk lain.');
        return this.load(trx, actor, id);
      }
      const receipt = (
        await sql<{
          status: string;
          version_no: number;
          branch_id: string;
          customer_id: string;
        }>`SELECT status,version_no,branch_id,customer_id FROM payment_receipts
          WHERE company_id=${actor.companyId}::uuid AND id=${id}::uuid FOR UPDATE NOWAIT`.execute(
          trx,
        )
      ).rows[0];
      const draft = (
        await sql<{
          payment_line_id: string;
          sales_invoice_id: string;
          counter_id: string;
          payment_method_id: string;
          method_type: NonCashType;
          amount: string;
          reference_key: string;
          created_by: string;
        }>`SELECT payment_line_id,sales_invoice_id,counter_id,payment_method_id,method_type,amount::text,
            reference_key,created_by FROM payment_noncash_drafts
          WHERE company_id=${actor.companyId}::uuid AND payment_receipt_id=${id}::uuid`.execute(trx)
      ).rows[0];
      if (!receipt || !draft)
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Struk tidak ditemukan.');
      if (receipt.branch_id !== branch || draft.counter_id !== counter)
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Struk ini dari loket lain.');
      if (receipt.status !== 'DRAFT') throw conflict('Struk ini sudah diposting atau dibatalkan.');
      if (receipt.version_no !== input.expected_version)
        throw new AppError(409, 'VERSION_CONFLICT', 'Versi struk berubah; muat ulang.');
      await this.counterMethod(trx, actor, draft.payment_method_id, branch, counter);
      const inv = (
        await sql<{
          status: string;
          original_amount: string;
          paid_amount_cache: string;
          remaining_amount_cache: string;
        }>`SELECT status,original_amount::text,paid_amount_cache::text,remaining_amount_cache::text
          FROM sales_invoices WHERE company_id=${actor.companyId}::uuid AND id=${draft.sales_invoice_id}::uuid
          FOR UPDATE NOWAIT`.execute(trx)
      ).rows[0]!;
      if (!['POSTED', 'LOCKED'].includes(inv.status))
        throw conflict('Faktur ini sudah dibatalkan.');
      if (scaled(draft.amount, 2) > scaled(inv.remaining_amount_cache, 2))
        throw AppError.validation(
          'amount',
          'INVOICE_OVERALLOCATED',
          'Jumlah melebihi sisa tagihan faktur.',
        );
      const at = (await sql<{ at: Date }>`SELECT clock_timestamp() AS "at"`.execute(trx)).rows[0]!
        .at;
      const postingId = randomUUID(),
        allocation = randomUUID();
      await sql`UPDATE payment_lines SET settlement_status='SETTLED'
        WHERE company_id=${actor.companyId}::uuid AND id=${draft.payment_line_id}::uuid AND settlement_status='UNSETTLED'`.execute(
        trx,
      );
      await sql`UPDATE payment_receipts SET status='POSTED',posted_at=${at},posted_by=${actor.userId},
          unallocated_amount_cache=0,updated_at=${at},updated_by=${actor.userId},version_no=version_no+1
        WHERE company_id=${actor.companyId}::uuid AND id=${id}::uuid`.execute(trx);
      await sql`INSERT INTO payment_allocations(id,company_id,created_by,payment_line_id,sales_invoice_id,
          customer_deposit_ledger_id,amount,allocated_at)
        VALUES(${allocation},${actor.companyId},${actor.userId},${draft.payment_line_id},${draft.sales_invoice_id},
          NULL,${draft.amount}::numeric,${at})`.execute(trx);
      await sql`INSERT INTO receivable_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,customer_id,
          sales_invoice_id,payment_allocation_id,entry_type,amount_delta,reference_type,reference_id)
        VALUES(${randomUUID()},${actor.companyId},${postingId},1,${at},${actor.userId},${receipt.customer_id},
          ${draft.sales_invoice_id},${allocation},'PAYMENT',-${draft.amount}::numeric,'payment_receipt',${id})`.execute(
        trx,
      );
      const paid = formatted(scaled(inv.paid_amount_cache, 2) + scaled(draft.amount, 2), 2),
        remaining = formatted(scaled(inv.remaining_amount_cache, 2) - scaled(draft.amount, 2), 2);
      await sql`UPDATE sales_invoices SET paid_amount_cache=${paid}::numeric,remaining_amount_cache=${remaining}::numeric,
          payment_status=${remaining === '0.00' ? 'PAID' : 'PARTIAL'},updated_at=${at},updated_by=${actor.userId},
          version_no=version_no+1
        WHERE company_id=${actor.companyId}::uuid AND id=${draft.sales_invoice_id}::uuid`.execute(
        trx,
      );
      await sql`INSERT INTO payment_noncash_postings(id,company_id,payment_receipt_id,payment_method_id,reference_key,
          posted_at,posted_by)
        VALUES(${postingId},${actor.companyId},${id},${draft.payment_method_id},${draft.reference_key},${at},
          ${actor.userId})`.execute(trx);
      const result = await this.load(trx, actor, id);
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'payment.receipt.posted',
        entityType: 'payment_receipt',
        entityId: id,
        branchId: branch,
        requestId: actor.requestId,
        after: result as unknown as JsonValue,
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'payment_receipt',
        aggregateId: id,
        eventType: 'payment.receipt.posted',
        requestId: actor.requestId,
        payload: {
          resource_id: id,
          kind: 'NONCASH',
          method_type: draft.method_type,
          amount: draft.amount,
          sales_invoice_id: draft.sales_invoice_id,
        },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: result as unknown as JsonValue,
        resourceType: 'payment_receipt',
        resourceId: id,
      });
      return result;
    });
  }

  async read(actor: ActorContext, receiptId: string): Promise<NonCashReceipt> {
    const id = uuid.parse(receiptId);
    return this.run(async (trx) => {
      const auth = await this.cash.authority(trx, actor, 'payment.receipt.read');
      const receipt = await this.load(trx, actor, id);
      if (!this.access.isContextAllowed(auth.scopes, actor.companyId, receipt.branch_id))
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Struk tidak ditemukan.');
      return receipt;
    });
  }

  private async load(trx: Trx, actor: ActorContext, id: string): Promise<NonCashReceipt> {
    const row = (
      await sql<{
        id: string;
        document_no: string;
        status: string;
        version_no: number;
        branch_id: string;
        counter_id: string;
        customer_id: string;
        total_amount: string;
        method_id: string;
        method_code: string;
        method_name: string;
        method_type: NonCashType;
        bank_id: string | null;
        bank_code: string | null;
        bank_name: string | null;
        reference_no: string;
        invoice_id: string;
        invoice_no: string;
        original_amount: string;
        remaining_amount: string;
        posting_id: string | null;
        posted_at: Date | null;
      }>`SELECT r.id,r.document_no,r.status,r.version_no,r.branch_id,d.counter_id,r.customer_id,
          r.total_amount::text,m.id method_id,m.code method_code,m.name method_name,d.method_type,
          b.id bank_id,b.code bank_code,b.name bank_name,d.reference_no,i.id invoice_id,i.document_no invoice_no,
          i.original_amount::text,i.remaining_amount_cache::text remaining_amount,p.id posting_id,p.posted_at
        FROM payment_receipts r
        JOIN payment_noncash_drafts d ON d.company_id=r.company_id AND d.payment_receipt_id=r.id
        JOIN payment_methods m ON m.company_id=d.company_id AND m.id=d.payment_method_id
        LEFT JOIN banks b ON b.company_id=d.company_id AND b.id=d.bank_id
        JOIN sales_invoices i ON i.company_id=d.company_id AND i.id=d.sales_invoice_id
        LEFT JOIN payment_noncash_postings p ON p.company_id=r.company_id AND p.payment_receipt_id=r.id
        WHERE r.company_id=${actor.companyId}::uuid AND r.id=${id}::uuid`.execute(trx)
    ).rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Struk tidak ditemukan.');
    return {
      id: row.id,
      kind: 'NONCASH',
      document_no: row.document_no,
      status: row.status,
      version_no: row.version_no,
      branch_id: row.branch_id,
      counter_id: row.counter_id,
      customer_id: row.customer_id,
      total_amount: money.parse(row.total_amount),
      method: {
        id: row.method_id,
        code: row.method_code,
        name: row.method_name,
        type: row.method_type,
      },
      bank:
        row.bank_id && row.bank_code && row.bank_name
          ? { id: row.bank_id, code: row.bank_code, name: row.bank_name }
          : null,
      reference_no: row.reference_no,
      invoice: {
        id: row.invoice_id,
        document_no: row.invoice_no,
        original_amount: row.original_amount,
        remaining_amount: row.remaining_amount,
      },
      posting: row.posting_id ? { id: row.posting_id, posted_at: iso(row.posted_at) } : null,
      permitted_actions: row.status === 'DRAFT' ? ['post'] : [],
    };
  }
}
