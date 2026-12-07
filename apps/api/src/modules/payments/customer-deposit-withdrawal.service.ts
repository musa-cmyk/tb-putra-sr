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
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { CustomerDepositService } from './customer-deposit.service.js';

// DEP-03 (Owner 2026-12-06, deposit recommendation 3): taking deposit money back needs the
// Pemeriksa. request (nothing moves) -> Pemeriksa approves (F0-B) -> paid once: cash from the payer's
// own open drawer, or a transfer from a store account with its reference. The balance is checked
// again at payout; a rejected request, or an approved one not paid, can be cancelled.

type Trx = Transaction<DatabaseSchema>;
export const WITHDRAW = 'finance.deposit.withdraw';
export const WITHDRAW_SUBJECT = 'customer.deposit.withdrawal';
const ENDED = ['REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED'];

const uuid = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu,
    'ID tidak valid',
  );
const version = z.number().int().positive().max(2147483646);
export const withdrawRequestSchema = z
  .object({
    method_type: z.enum(['CASH', 'BANK_TRANSFER']),
    amount: z
      .string()
      .regex(/^\d{1,15}(?:\.\d{1,2})?$/u, 'Jumlah tidak valid')
      .refine((v) => Number(v) > 0, 'Jumlah harus lebih dari nol'),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();
export const withdrawPaySchema = z
  .object({
    expected_version: version,
    bank_id: uuid.nullable().optional(),
    reference_no: z
      .string()
      .transform((v) => v.normalize('NFC').trim())
      .pipe(z.string().min(1).max(160))
      .nullable()
      .optional(),
  })
  .strict();
const versionOnly = z.object({ expected_version: version }).strict();
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;
const record = (value: object) => JSON.parse(JSON.stringify(value)) as Record<string, JsonValue>;
const conflict = (message: string, retryable = false) =>
  new AppError(409, 'STATE_CONFLICT', message, retryable);
const cents = (v: string) => {
  const [whole, fraction = ''] = v.split('.');
  return BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
};
const money = (c: bigint) => `${c / 100n}.${(c % 100n).toString().padStart(2, '0')}`;

export type WithdrawalRow = {
  id: string;
  company_id: string;
  branch_id: string;
  customer_id: string;
  customer_name: string;
  status: string;
  method_type: string;
  amount: string;
  reason: string;
  approval_request_id: string | null;
  approval_status: string | null;
  approval_no: string | null;
  requested_by: string;
  requested_at: string;
  reference_no: string | null;
  paid_at: string | null;
  version_no: number;
};

@Injectable()
export class CustomerDepositWithdrawalService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(IdempotencyService) readonly idempotency: IdempotencyService,
    @Inject(ApprovalRequestService) private readonly requests: ApprovalRequestService,
    @Inject(CustomerDepositService) private readonly deposits: CustomerDepositService,
  ) {}

  async row(trx: Trx, companyId: string, id: string, lock = false): Promise<WithdrawalRow> {
    const row = (
      await sql<WithdrawalRow>`SELECT w.id,w.company_id,w.branch_id,w.customer_id,c.name customer_name,w.status,
          w.method_type,w.amount::text,w.reason,w.approval_request_id,a.status approval_status,
          a.document_no approval_no,w.requested_by,w.requested_at,w.reference_no,w.paid_at,w.version_no
        FROM customer_deposit_withdrawals w JOIN customers c ON c.company_id=w.company_id AND c.id=w.customer_id
        LEFT JOIN approval_requests a ON a.company_id=w.company_id AND a.id=w.approval_request_id
        WHERE w.company_id=${companyId} AND w.id=${id}::uuid ${lock ? sql`FOR UPDATE OF w` : sql``}`.execute(
        trx,
      )
    ).rows[0];
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Penarikan deposit tidak ditemukan.');
    return row;
  }

  canonical(_trx: Trx, row: WithdrawalRow): Promise<JsonValue> {
    return Promise.resolve(
      json({
        customer_deposit_withdrawal_id: row.id,
        customer_id: row.customer_id,
        customer_name: row.customer_name,
        method_type: row.method_type,
        amount: row.amount,
        reason: row.reason,
      }),
    );
  }

  async describe(trx: Trx, row: WithdrawalRow): Promise<JsonValue> {
    const balance = await this.deposits.balance(trx, row.company_id, row.customer_id);
    return json({
      ringkasan: `Penarikan deposit ${row.customer_name} Rp ${row.amount} (${row.method_type === 'CASH' ? 'tunai dari laci' : 'transfer'}). Alasan: ${row.reason}. Saldo deposit saat ini Rp ${balance}.`,
      pelanggan: row.customer_name,
      jumlah: row.amount,
      cara: row.method_type === 'CASH' ? 'Tunai dari laci kasir' : 'Transfer dari rekening toko',
      alasan: row.reason,
      saldo_sekarang: balance,
      jika_disetujui:
        'Uang boleh dibayarkan ke pelanggan; saldo deposit berkurang saat dibayarkan.',
    });
  }

  async lock(trx: Trx, companyId: string, id: string) {
    await this.row(trx, companyId, id, true);
  }

  /** F0-B activation: approved; nothing moves yet. */
  async activate(trx: Trx, actor: ActorContext, id: string) {
    const row = await this.row(trx, actor.companyId, id, true);
    if (row.status !== 'REQUESTED') throw conflict('Penarikan ini tidak menunggu persetujuan.');
    await sql`UPDATE customer_deposit_withdrawals SET status='APPROVED',version_no=version_no+1
      WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(trx);
    return { id, status: 'APPROVED', customer: row.customer_name, amount: row.amount };
  }

  private async scoped(trx: Trx, actor: ActorContext, row: WithdrawalRow) {
    if (
      !this.access.isContextAllowed(
        await this.access.scopes(actor, trx),
        actor.companyId,
        row.branch_id,
      )
    )
      throw new AppError(404, 'NOT_FOUND', 'Penarikan deposit tidak ditemukan.');
  }

  private async event(
    trx: Trx,
    actor: ActorContext,
    row: WithdrawalRow,
    action: string,
    after: object,
  ) {
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action,
      entityType: 'customer',
      entityId: row.customer_id,
      requestId: actor.requestId,
      branchId: row.branch_id,
      before: record({ status: row.status, version_no: row.version_no }),
      after: record(after),
    });
    await this.outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: 'customer',
      aggregateId: row.customer_id,
      eventType: action,
      requestId: actor.requestId,
      payload: record(after),
    });
  }

  private async transaction<T>(work: (trx: Trx) => Promise<T>): Promise<T> {
    try {
      return await this.db.transaction().execute(work);
    } catch (error) {
      const e = error as { code?: string; constraint?: string };
      if (e.code === '23505' && e.constraint === 'customer_deposit_withdrawals_reference_uq')
        throw conflict('Nomor referensi transfer ini sudah dipakai untuk rekening yang sama.');
      if (e.code === '55P03' || e.code === '40001' || e.code === '40P01')
        throw conflict('Sedang diproses bersamaan; coba lagi.', true);
      throw error;
    }
  }

  async list(actor: ActorContext, rawId: string) {
    const customerId = uuid.parse(rawId);
    return this.db.transaction().execute(async (trx) => {
      if (!(await this.access.hasPermission(actor, 'finance.deposit.read', trx)))
        throw new AppError(403, 'FORBIDDEN', 'Izin melihat deposit diperlukan.');
      const rows = (
        await sql<{ id: string }>`SELECT id FROM customer_deposit_withdrawals
          WHERE company_id=${actor.companyId} AND customer_id=${customerId}::uuid
          ORDER BY requested_at DESC LIMIT 20`.execute(trx)
      ).rows;
      const scopes = await this.access.scopes(actor, trx);
      const items = [];
      for (const r of rows) {
        const row = await this.row(trx, actor.companyId, r.id);
        if (this.access.isContextAllowed(scopes, actor.companyId, row.branch_id)) items.push(row);
      }
      return json({ items });
    });
  }

  /** Request a withdrawal (nothing moves); it waits for the Pemeriksa. */
  async request(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const customerId = uuid.parse(rawId),
      input = withdrawRequestSchema.parse(raw);
    z.string().min(1).max(128).parse(key);
    return this.transaction(async (trx) => {
      if (!(await this.access.hasPermission(actor, WITHDRAW, trx)))
        throw new AppError(403, 'FORBIDDEN', 'Izin penarikan deposit diperlukan.');
      const branch = (
        await sql<{
          selected_branch_id: string | null;
        }>`SELECT selected_branch_id FROM user_sessions
          WHERE company_id=${actor.companyId} AND id=${actor.sessionId}::uuid`.execute(trx)
      ).rows[0]?.selected_branch_id;
      if (!branch) throw conflict('Pilih cabang dulu.');
      if (
        !this.access.isContextAllowed(await this.access.scopes(actor, trx), actor.companyId, branch)
      )
        throw new AppError(403, 'SCOPE_FORBIDDEN', 'Cabang ini di luar akses Anda.');
      const customer = (
        await sql<{
          id: string;
          name: string;
        }>`SELECT id,name FROM customers WHERE company_id=${actor.companyId}
          AND id=${customerId}::uuid AND deleted_at IS NULL FOR UPDATE`.execute(trx)
      ).rows[0];
      if (!customer) throw new AppError(404, 'NOT_FOUND', 'Pelanggan tidak ditemukan.');
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'finance.deposit.withdraw.request',
        key,
        requestHash: this.idempotency.requestHash({ customerId, input, actor: actor.userId }),
      });
      if (claim.replay) return claim.responseJson;
      const amount = cents(input.amount);
      const balance = cents(await this.deposits.balance(trx, actor.companyId, customerId));
      const held = (
        await sql<{ h: string }>`SELECT coalesce(sum(w.amount),0)::numeric(19,2)::text h
          FROM customer_deposit_withdrawals w
          LEFT JOIN approval_requests a ON a.company_id=w.company_id AND a.id=w.approval_request_id
          WHERE w.company_id=${actor.companyId} AND w.customer_id=${customerId}::uuid
            AND (w.status='APPROVED' OR (w.status='REQUESTED'
              AND coalesce(a.status,'PENDING') NOT IN ('REJECTED','RETURNED','CANCELLED','EXPIRED')))`.execute(
          trx,
        )
      ).rows[0]!.h;
      if (amount > balance - cents(held))
        throw conflict('Saldo deposit tidak cukup (termasuk penarikan lain yang belum selesai).');
      const id = randomUUID();
      await sql`INSERT INTO customer_deposit_withdrawals(id,company_id,branch_id,customer_id,method_type,amount,reason,
          requested_by,requested_at)
        VALUES(${id},${actor.companyId},${branch}::uuid,${customerId}::uuid,${input.method_type},
          ${money(amount)}::numeric,${input.reason},${actor.userId},clock_timestamp())`.execute(
        trx,
      );
      const row = await this.row(trx, actor.companyId, id);
      const approval = await this.requests.createWithinTransaction(
        trx,
        actor,
        `deposit-withdrawal:${id}`,
        {
          subjectType: WITHDRAW_SUBJECT,
          subjectId: id,
          actionCode: WITHDRAW,
          proposedPayload: await this.canonical(trx, row),
          payloadSchemaVersion: 1,
          expectedSubjectVersion: 1,
        },
      );
      await sql`UPDATE customer_deposit_withdrawals SET approval_request_id=${approval.id}::uuid
        WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(trx);
      const result = { ...(await this.row(trx, actor.companyId, id)) };
      await this.event(trx, actor, row, 'finance.deposit.withdrawal_requested', result);
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: json(result),
        resourceType: 'customer_deposit_withdrawal',
        resourceId: id,
      });
      return json(result);
    });
  }

  /** Pay an approved withdrawal once. */
  async pay(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const id = uuid.parse(rawId),
      input = withdrawPaySchema.parse(raw);
    z.string().min(1).max(128).parse(key);
    return this.transaction(async (trx) => {
      if (!(await this.access.hasPermission(actor, WITHDRAW, trx)))
        throw new AppError(403, 'FORBIDDEN', 'Izin penarikan deposit diperlukan.');
      const found = await this.row(trx, actor.companyId, id);
      await this.scoped(trx, actor, found);
      await sql`SELECT 1 FROM customers WHERE company_id=${actor.companyId} AND id=${found.customer_id}::uuid
        FOR UPDATE`.execute(trx);
      const row = await this.row(trx, actor.companyId, id, true);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'finance.deposit.withdraw.pay',
        key,
        requestHash: this.idempotency.requestHash({ id, input, actor: actor.userId }),
      });
      if (claim.replay) return claim.responseJson;
      if (row.version_no !== input.expected_version)
        throw new AppError(409, 'VERSION_CONFLICT', 'Penarikan sudah berubah; muat ulang.');
      if (row.status === 'REQUESTED') throw conflict('Penarikan harus disetujui Pemeriksa dulu.');
      if (row.status !== 'APPROVED') throw conflict('Penarikan ini sudah dibayar atau dibatalkan.');
      const amount = cents(row.amount);
      if (amount > cents(await this.deposits.balance(trx, actor.companyId, row.customer_id)))
        throw conflict('Saldo deposit sudah tidak cukup; batalkan dan ajukan ulang.');
      const at = (
        await sql<{ at: Date }>`SELECT clock_timestamp() AS "at"`.execute(trx)
      ).rows[0]!.at.toISOString();
      const depositPosting = randomUUID();
      let drawer: { id: string; document_no: string } | null = null,
        cashPosting: string | null = null,
        bankId: string | null = null,
        reference: string | null = null;
      if (row.method_type === 'CASH') {
        if (input.bank_id || input.reference_no)
          throw AppError.validation(
            'reference_no',
            'CASH_NO_REFERENCE',
            'Penarikan tunai tanpa referensi.',
          );
        const drawers = (
          await sql<{
            id: string;
            document_no: string;
            expected: string;
          }>`SELECT id,document_no,expected_amount_cache::text expected FROM cash_sessions
            WHERE company_id=${actor.companyId} AND branch_id=${row.branch_id}::uuid
              AND cashier_id=${actor.userId} AND status='OPEN' ORDER BY id FOR UPDATE`.execute(trx)
        ).rows;
        if (drawers.length !== 1)
          throw conflict('Buka laci kas Anda di cabang ini untuk membayar penarikan tunai.');
        const d = drawers[0]!;
        if (cents(d.expected) < amount) throw conflict('Uang di laci kas tidak cukup.');
        drawer = { id: d.id, document_no: d.document_no };
        cashPosting = randomUUID();
        await sql`INSERT INTO cash_movements(id,company_id,posting_id,sequence_no,occurred_at,created_by,
            cash_session_id,movement_type,amount_delta,reference_type,reference_id)
          VALUES(${randomUUID()},${actor.companyId},${cashPosting},1,${at}::timestamptz,${actor.userId},
            ${d.id}::uuid,'DEPOSIT_WITHDRAW',-${row.amount}::numeric,'customer_deposit_withdrawal',${id}::uuid)`.execute(
          trx,
        );
        await sql`UPDATE cash_sessions SET expected_amount_cache=${money(cents(d.expected) - amount)}::numeric,
            version_no=version_no+1,updated_at=${at}::timestamptz,updated_by=${actor.userId}
          WHERE company_id=${actor.companyId} AND id=${d.id}::uuid`.execute(trx);
      } else {
        if (!input.bank_id || !input.reference_no)
          throw AppError.validation(
            'reference_no',
            'TRANSFER_DETAILS_REQUIRED',
            'Transfer perlu rekening toko dan nomor referensi.',
          );
        const bank = (
          await sql<{ id: string }>`SELECT id FROM banks WHERE company_id=${actor.companyId}
            AND id=${input.bank_id}::uuid AND active AND deleted_at IS NULL
            AND (branch_id IS NULL OR branch_id=${row.branch_id}::uuid)`.execute(trx)
        ).rows[0];
        if (!bank)
          throw AppError.validation('bank_id', 'BANK_UNKNOWN', 'Rekening toko tidak ditemukan.');
        bankId = bank.id;
        reference = input.reference_no;
      }
      await sql`INSERT INTO customer_deposit_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
          customer_id,entry_type,amount_delta,reference_type,reference_id)
        VALUES(${randomUUID()},${actor.companyId},${depositPosting}::uuid,1,${at}::timestamptz,${actor.userId},
          ${row.customer_id}::uuid,'WITHDRAW',-${row.amount}::numeric,'customer_deposit_withdrawal',${id}::uuid)`.execute(
        trx,
      );
      await sql`UPDATE customer_deposit_withdrawals SET status='PAID',version_no=version_no+1,bank_id=${bankId}::uuid,
          reference_no=${reference},cash_session_id=${drawer?.id ?? null}::uuid,cash_posting_id=${cashPosting}::uuid,
          deposit_posting_id=${depositPosting}::uuid,paid_by=${actor.userId}::uuid,paid_at=${at}::timestamptz,
          pay_txid=txid_current()
        WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(trx);
      const result = {
        ...(await this.row(trx, actor.companyId, id)),
        drawer,
        balance: await this.deposits.balance(trx, actor.companyId, row.customer_id),
      };
      await this.event(trx, actor, row, 'finance.deposit.withdrawn', result);
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: json(result),
        resourceType: 'customer_deposit_withdrawal',
        resourceId: id,
      });
      return json(result);
    });
  }

  /** Cancel a rejected request, or an approved one not paid. */
  async cancel(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const id = uuid.parse(rawId),
      input = versionOnly.parse(raw);
    z.string().min(1).max(128).parse(key);
    return this.transaction(async (trx) => {
      if (!(await this.access.hasPermission(actor, WITHDRAW, trx)))
        throw new AppError(403, 'FORBIDDEN', 'Izin penarikan deposit diperlukan.');
      const row = await this.row(trx, actor.companyId, id, true);
      await this.scoped(trx, actor, row);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'finance.deposit.withdraw.cancel',
        key,
        requestHash: this.idempotency.requestHash({ id, input, actor: actor.userId }),
      });
      if (claim.replay) return claim.responseJson;
      if (row.version_no !== input.expected_version)
        throw new AppError(409, 'VERSION_CONFLICT', 'Penarikan sudah berubah; muat ulang.');
      if (!(
        row.status === 'APPROVED' ||
        (row.status === 'REQUESTED' && ENDED.includes(row.approval_status ?? ''))
      ))
        throw conflict(
          'Hanya penarikan yang ditolak, atau disetujui tetapi belum dibayar, yang bisa dibatalkan.',
        );
      await sql`UPDATE customer_deposit_withdrawals SET status='CANCELLED',version_no=version_no+1
        WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(trx);
      const result = await this.row(trx, actor.companyId, id);
      await this.event(trx, actor, row, 'finance.deposit.withdrawal_cancelled', result);
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: json(result),
        resourceType: 'customer_deposit_withdrawal',
        resourceId: id,
      });
      return json(result);
    });
  }
}
