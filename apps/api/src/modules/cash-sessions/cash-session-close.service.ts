import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { cashCents, cashDecimal, physicalCashAmount } from './cash-ledger-cutoff.js';

// CMD-13 close cash session. Owner decisions: CSH-CLOSE-01..04 (2026-11-05) — variance =
// actual − expected, automatic tolerance Rp0, every nonzero variance needs a reason and an
// independent approval, unknown source means BLOCKED, counts are append-only — and SIP-06
// (2026-11-14): unposted draft receipts block closing until posted or cancelled.
export const CASH_CLOSING_SUBJECT = 'cash.session_closing';
export const CASH_CLOSING_ACTION = 'cash.session.close_variance';
export const CASH_VARIANCE_REASON_MODULE = 'cash.variance';

const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
export const cashSessionCloseInput = z
  .object({
    expected_version: z.number().int().positive().max(2147483646),
    counted_amount: physicalCashAmount,
    reason_code_id: uuid.optional(),
    note: z.string().trim().min(1).max(1000).optional(),
  })
  .strict();
type Trx = Transaction<DatabaseSchema>;
type Session = {
  id: string;
  branch_id: string;
  counter_id: string;
  cashier_id: string;
  document_no: string;
  status: string;
  version_no: number;
  opening_amount: string;
  expected_amount_cache: string;
};
export interface CashSessionCloseReceipt {
  id: string;
  document_no: string;
  status: 'CLOSED' | 'PENDING_APPROVAL';
  version_no: number;
  closing_id: string;
  attempt_no: number;
  expected_amount: string;
  actual_amount: string;
  variance_amount: string;
  approval_request_id: string | null;
  receipt_count: number;
}
const conflict = (message: string) => new AppError(409, 'STATE_CONFLICT', message, false);
const blocked = (message: string) => new AppError(409, 'DEPENDENCY_UNAVAILABLE', message, false);
const changed = () =>
  new AppError(409, 'STATE_CONFLICT', 'Sesi kas sedang diproses bersamaan; muat ulang.', true);
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Record<string, JsonValue>;

@Injectable()
export class CashSessionCloseService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AccessPolicyService) private readonly access: AccessPolicyService,
    @Inject(IdempotencyService) private readonly idempotency: IdempotencyService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(ApprovalRequestService) private readonly requests: ApprovalRequestService,
  ) {}

  private async authority(trx: Trx, actor: ActorContext) {
    const row = (
      await sql<{ selected_branch_id: string | null; selected_counter_id: string | null }>`
      SELECT session.selected_branch_id,session.selected_counter_id
      FROM user_sessions session JOIN users u ON u.company_id=session.company_id AND u.id=session.user_id
      JOIN companies company ON company.id=session.company_id
      WHERE session.company_id=${actor.companyId} AND session.id=${actor.sessionId} AND session.user_id=${actor.userId}
        AND session.security_epoch=${actor.securityEpoch} AND session.status='ACTIVE' AND session.revoked_at IS NULL
        AND session.idle_expires_at>clock_timestamp() AND session.absolute_expires_at>clock_timestamp()
        AND u.active AND u.deleted_at IS NULL AND u.account_status='ACTIVE' AND company.active
      FOR UPDATE OF session,u NOWAIT`.execute(trx)
    ).rows[0];
    if (!row) throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Sesi login aktif diperlukan.');
    if (!(await this.access.hasPermission(actor, 'cash.session.close', trx)))
      throw new AppError(403, 'FORBIDDEN', 'Izin menutup kas diperlukan.');
    return { ...row, scopes: await this.access.scopes(actor, trx) };
  }

  async close(actor: ActorContext, key: string, rawId: string, body: unknown) {
    const id = uuid.parse(rawId),
      input = cashSessionCloseInput.parse(body);
    z.string().min(1).max(128).parse(key);
    try {
      return await this.db
        .transaction()
        .setIsolationLevel('read committed')
        .execute(async (trx) => {
          const authority = await this.authority(trx, actor);
          const claim = await this.idempotency.claim(trx, {
            companyId: actor.companyId,
            actorId: actor.userId,
            scope: 'cash.session.close',
            key,
            requestHash: this.idempotency.requestHash({ actor: actor.userId, id, input }),
          });
          if (claim.replay) {
            if (claim.resourceId !== id)
              throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Kunci terikat pada sesi lain.');
            return claim.responseJson as unknown as CashSessionCloseReceipt;
          }
          const session = (
            await sql<Session>`SELECT id,branch_id,counter_id,cashier_id,document_no,status,version_no,
              opening_amount::text,expected_amount_cache::text FROM cash_sessions
              WHERE company_id=${actor.companyId} AND id=${id}::uuid FOR UPDATE NOWAIT`.execute(trx)
          ).rows[0];
          // BR-11.01: only the session's own cashier, inside its branch/counter scope, closes it.
          if (
            !session ||
            session.cashier_id !== actor.userId ||
            !this.access.isContextAllowed(
              authority.scopes,
              actor.companyId,
              session.branch_id,
              null,
              session.counter_id,
            )
          )
            throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Sesi kas tidak ditemukan.');
          if (
            authority.selected_branch_id !== session.branch_id ||
            authority.selected_counter_id !== session.counter_id
          )
            throw conflict('Pilih loket sesi kas ini sebelum menutup.');
          if (session.version_no !== input.expected_version)
            throw new AppError(409, 'VERSION_CONFLICT', 'Versi sesi kas berubah; muat ulang.');
          const previous = (
            await sql<{
              attempt_no: number;
              approval_request_id: string | null;
            }>`SELECT attempt_no,approval_request_id FROM cash_session_closings
              WHERE company_id=${actor.companyId} AND cash_session_id=${id}::uuid
              ORDER BY attempt_no DESC LIMIT 1`.execute(trx)
          ).rows[0];
          if (session.status === 'PENDING_APPROVAL') {
            const released = (
              await sql<{
                ok: boolean;
              }>`SELECT cash_closing_request_released(${actor.companyId}::uuid,${previous?.approval_request_id ?? null}::uuid) AS ok`.execute(
                trx,
              )
            ).rows[0]?.ok;
            if (!released) throw conflict('Selisih kas masih menunggu keputusan pemeriksa.');
          } else if (!['OPEN', 'CLOSING'].includes(session.status))
            throw conflict('Sesi kas ini tidak dapat ditutup.');

          // Writer barrier: from CLOSING on, the database refuses new receipts, lines and cash
          // movements for this drawer (000057/000058), so the reconciliation below is final.
          const at = (await sql<{ at: Date }>`SELECT clock_timestamp() AS "at"`.execute(trx))
            .rows[0]!.at;
          let version = session.version_no;
          if (session.status !== 'CLOSING') {
            await sql`UPDATE cash_sessions SET status='CLOSING',version_no=version_no+1,updated_at=${at},
                updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(
              trx,
            );
            version += 1;
          }

          // CSH-CLOSE-03 source reconciliation.
          const receipts = (
            await sql<{
              id: string;
              status: string;
              document_no: string;
            }>`SELECT id,status,document_no FROM payment_receipts WHERE company_id=${actor.companyId}
              AND cash_session_id=${id}::uuid ORDER BY id FOR SHARE`.execute(trx)
          ).rows;
          const open = receipts.filter((r) => !['POSTED', 'FAILED'].includes(r.status));
          if (open.some((r) => r.status === 'DRAFT'))
            throw new AppError(
              409,
              'STATE_CONFLICT',
              'Masih ada struk tunai yang belum diposting. Posting atau batalkan dulu sebelum menutup kas.',
              false,
              open
                .filter((r) => r.status === 'DRAFT')
                .map((r) => ({
                  field: 'payment_receipts',
                  code: 'UNPOSTED_RECEIPT',
                  message: r.document_no,
                })),
            );
          if (open.length)
            throw blocked('Status struk pada laci ini belum didukung penutupan kas.');
          const movements = (
            await sql<{
              movement_type: string;
              reference_type: string;
              reference_id: string;
              amount: string;
            }>`SELECT movement_type,reference_type,reference_id,sum(amount_delta)::text amount
              FROM cash_movements WHERE company_id=${actor.companyId} AND cash_session_id=${id}::uuid
              GROUP BY movement_type,reference_type,reference_id ORDER BY reference_id,movement_type`.execute(
              trx,
            )
          ).rows;
          const posted = new Set(receipts.filter((r) => r.status === 'POSTED').map((r) => r.id));
          // VOID-01: a same-day sale void refunds cash from this drawer (000077 witness).
          const refunds = new Map(
            (
              await sql<{
                id: string;
                refund_amount: string;
              }>`SELECT id,refund_amount::text FROM sales_order_voids WHERE company_id=${actor.companyId}
                AND refund_cash_session_id=${id}::uuid AND status='POSTED' FOR SHARE`.execute(trx)
            ).rows.map((v) => [v.id, cashCents(v.refund_amount)]),
          );
          // RET-06: a sales return settlement refunds cash from the settling cashier's drawer (000092).
          const returnRefunds = new Map(
            (
              await sql<{
                id: string;
                refund_amount: string;
              }>`SELECT id,refund_amount::text FROM sales_return_settlements WHERE company_id=${actor.companyId}
                AND cash_session_id=${id}::uuid AND refund_amount>0 FOR SHARE`.execute(trx)
            ).rows.map((v) => [v.id, cashCents(v.refund_amount)]),
          );
          // AP-02: a supplier cash payment leaves the payer's drawer (000097).
          const supplierPayments = new Map(
            (
              await sql<{
                id: string;
                total_amount: string;
              }>`SELECT id,total_amount::text FROM supplier_payments WHERE company_id=${actor.companyId}
                AND cash_session_id=${id}::uuid AND status='POSTED' FOR SHARE`.execute(trx)
            ).rows.map((v) => [v.id, cashCents(v.total_amount)]),
          );
          // DEP-01: a cash deposit top-up came into the cashier's drawer (000099).
          const depositTopups = new Map(
            (
              await sql<{
                id: string;
                amount: string;
              }>`SELECT id,amount::text FROM customer_deposit_topups WHERE company_id=${actor.companyId}
                AND cash_session_id=${id}::uuid FOR SHARE`.execute(trx)
            ).rows.map((v) => [v.id, cashCents(v.amount)]),
          );
          const depositWithdrawals = new Map(
            (
              await sql<{
                id: string;
                amount: string;
              }>`SELECT id,amount::text FROM customer_deposit_withdrawals WHERE company_id=${actor.companyId}
                AND cash_session_id=${id}::uuid AND status='PAID' FOR SHARE`.execute(trx)
            ).rows.map((v) => [v.id, cashCents(v.amount)]),
          );
          const net = new Map<string, bigint>();
          let ledger = 0n;
          for (const m of movements) {
            if (
              m.movement_type === 'DEPOSIT_TOPUP' &&
              m.reference_type === 'customer_deposit_topup'
            ) {
              const received = depositTopups.get(m.reference_id);
              if (received === undefined || cashCents(m.amount) !== received)
                throw blocked(
                  'Setoran deposit tidak cocok dengan catatan; kas tidak dapat ditutup.',
                );
              depositTopups.delete(m.reference_id);
              ledger += cashCents(m.amount);
              continue;
            }
            if (
              m.movement_type === 'DEPOSIT_WITHDRAW' &&
              m.reference_type === 'customer_deposit_withdrawal'
            ) {
              const paid = depositWithdrawals.get(m.reference_id);
              if (paid === undefined || cashCents(m.amount) !== -paid)
                throw blocked(
                  'Penarikan deposit tidak cocok dengan catatan; kas tidak dapat ditutup.',
                );
              depositWithdrawals.delete(m.reference_id);
              ledger += cashCents(m.amount);
              continue;
            }
            if (m.movement_type === 'SUPPLIER_PAYMENT' && m.reference_type === 'supplier_payment') {
              const paid = supplierPayments.get(m.reference_id);
              if (paid === undefined || cashCents(m.amount) !== -paid)
                throw blocked(
                  'Pembayaran supplier tidak cocok dengan catatan; kas tidak dapat ditutup.',
                );
              supplierPayments.delete(m.reference_id);
              ledger += cashCents(m.amount);
              continue;
            }
            if (
              m.movement_type === 'SALES_RETURN_REFUND' &&
              m.reference_type === 'sales_return_settlement'
            ) {
              const refund = returnRefunds.get(m.reference_id);
              if (refund === undefined || cashCents(m.amount) !== -refund)
                throw blocked(
                  'Pengembalian uang retur tidak cocok dengan catatan; kas tidak dapat ditutup.',
                );
              returnRefunds.delete(m.reference_id);
              ledger += cashCents(m.amount);
              continue;
            }
            if (
              m.movement_type === 'SALES_VOID_REFUND' &&
              m.reference_type === 'sales_order_void'
            ) {
              const refund = refunds.get(m.reference_id);
              if (refund === undefined || cashCents(m.amount) !== -refund)
                throw blocked(
                  'Pengembalian uang batal penjualan tidak cocok dengan catatan; kas tidak dapat ditutup.',
                );
              refunds.delete(m.reference_id);
              ledger += cashCents(m.amount);
              continue;
            }
            if (
              !['PAYMENT_RECEIPT', 'PAYMENT_CHANGE'].includes(m.movement_type) ||
              m.reference_type !== 'payment_receipt' ||
              !posted.has(m.reference_id)
            )
              throw blocked(
                'Ada pergerakan kas dengan sumber yang tidak dikenal; kas tidak dapat ditutup.',
              );
            const cents = cashCents(m.amount);
            net.set(m.reference_id, (net.get(m.reference_id) ?? 0n) + cents);
            ledger += cents;
          }
          if (refunds.size)
            throw blocked(
              'Pengembalian uang batal penjualan tidak cocok dengan catatan; kas tidak dapat ditutup.',
            );
          if (returnRefunds.size)
            throw blocked(
              'Pengembalian uang retur tidak cocok dengan catatan; kas tidak dapat ditutup.',
            );
          if (depositTopups.size)
            throw blocked('Setoran deposit tidak cocok dengan catatan; kas tidak dapat ditutup.');
          if (depositWithdrawals.size)
            throw blocked('Penarikan deposit tidak cocok dengan catatan; kas tidak dapat ditutup.');
          if (supplierPayments.size)
            throw blocked(
              'Pembayaran supplier tidak cocok dengan catatan; kas tidak dapat ditutup.',
            );
          const cashLines = (
            await sql<{
              receipt_id: string;
              amount: string;
            }>`SELECT l.payment_receipt_id receipt_id,sum(l.amount)::text amount FROM payment_lines l
              JOIN payment_receipts r ON r.company_id=l.company_id AND r.id=l.payment_receipt_id
              JOIN payment_methods m ON m.company_id=l.company_id AND m.id=l.payment_method_id
              WHERE l.company_id=${actor.companyId} AND r.cash_session_id=${id}::uuid AND r.status='POSTED'
                AND m.method_type='CASH' GROUP BY l.payment_receipt_id`.execute(trx)
          ).rows;
          const lineTotals = new Map(cashLines.map((l) => [l.receipt_id, cashCents(l.amount)]));
          for (const receiptId of new Set([...net.keys(), ...lineTotals.keys()]))
            if ((net.get(receiptId) ?? 0n) !== (lineTotals.get(receiptId) ?? 0n))
              throw blocked(
                'Pergerakan kas tidak cocok dengan struk yang diposting; kas tidak dapat ditutup.',
              );
          const expectedCents = cashCents(session.opening_amount) + ledger;
          if (expectedCents !== cashCents(session.expected_amount_cache))
            throw blocked(
              'Saldo kas yang diharapkan tidak cocok dengan catatan; kas tidak dapat ditutup.',
            );
          const expected = cashDecimal(expectedCents);
          const variance = cashDecimal(cashCents(input.counted_amount) - expectedCents);
          const balanced = variance === '0.00';

          // BR-11.07 / CSH-CLOSE-02: every nonzero variance needs a reason (note when required).
          let reason: { id: string; requires_note: boolean } | undefined;
          if (!balanced) {
            if (!input.reason_code_id)
              throw AppError.validation(
                'reason_code_id',
                'REASON_REQUIRED',
                'Selisih kas wajib diberi alasan.',
              );
            reason = (
              await sql<{
                id: string;
                requires_note: boolean;
              }>`SELECT id,requires_note FROM reason_codes WHERE company_id=${actor.companyId}
                AND id=${input.reason_code_id}::uuid AND module=${CASH_VARIANCE_REASON_MODULE}
                AND active AND deleted_at IS NULL FOR SHARE`.execute(trx)
            ).rows[0];
            if (!reason)
              throw AppError.validation(
                'reason_code_id',
                'INVALID_REASON',
                'Alasan selisih kas tidak tersedia.',
              );
            if (reason.requires_note && !input.note)
              throw AppError.validation(
                'note',
                'NOTE_REQUIRED',
                'Alasan ini wajib diberi catatan.',
              );
          }

          const source = {
            format: 'cash-close-source-v1',
            cash_session_id: id,
            session_version: version,
            captured_at: at.toISOString(),
            opening_amount: session.opening_amount,
            receipts: receipts.map((r) => ({ id: r.id, status: r.status })),
            movements,
            cash_ledger_amount: cashDecimal(ledger),
            expected_amount: expected,
            reconciliation: 'POSTED_RECEIPTS_MATCH_CASH_LEDGER',
          };
          const sourceHash = createHash('sha256').update(JSON.stringify(source)).digest('hex');
          const attempt = (previous?.attempt_no ?? 0) + 1;
          // CSH-CLOSE-04: counts are append-only; later attempts are recounts.
          const countId = randomUUID();
          await sql`INSERT INTO cash_counts(id,company_id,occurred_at,cash_session_id,count_type,counted_amount,
              counted_by,basis_json,basis_hash)
            VALUES(${countId},${actor.companyId},${at},${id}::uuid,${attempt === 1 ? 'CLOSING' : 'RECOUNT'},
              ${input.counted_amount}::numeric,${actor.userId},${JSON.stringify(source)}::jsonb,${sourceHash})`.execute(
            trx,
          );
          const closingId = randomUUID(),
            after = version + 1;
          let approvalRequestId: string | null = null;
          if (balanced) {
            await sql`UPDATE cash_sessions SET status='CLOSED',version_no=${after},actual_amount_cache=${input.counted_amount}::numeric,
                variance_amount_cache=0,closed_at=${at},closed_by=${actor.userId},updated_at=${at},updated_by=${actor.userId}
              WHERE company_id=${actor.companyId} AND id=${id}::uuid AND version_no=${version}`.execute(
              trx,
            );
          } else {
            await sql`UPDATE cash_sessions SET status='PENDING_APPROVAL',version_no=${after},
                actual_amount_cache=${input.counted_amount}::numeric,variance_amount_cache=${variance}::numeric,
                updated_at=${at},updated_by=${actor.userId}
              WHERE company_id=${actor.companyId} AND id=${id}::uuid AND version_no=${version}`.execute(
              trx,
            );
            // No policy, no independent checker or a self-approving step: the whole close rolls
            // back (CSH-CLOSE-03 "approval unavailable means BLOCKED").
            const request = await this.requests.createWithinTransaction(
              trx,
              actor,
              `${key}:variance`,
              {
                subjectType: CASH_CLOSING_SUBJECT,
                subjectId: id,
                actionCode: CASH_CLOSING_ACTION,
                payloadSchemaVersion: 1,
                expectedSubjectVersion: after,
                proposedPayload: {
                  cash_session_id: id,
                  document_no: session.document_no,
                  attempt_no: attempt,
                  expected_amount: expected,
                  actual_amount: input.counted_amount,
                  variance_amount: variance,
                  reason_code_id: reason!.id,
                  note: input.note ?? null,
                  source_hash: sourceHash,
                },
              },
            );
            approvalRequestId = request.id;
          }
          await sql`INSERT INTO cash_session_closings(id,company_id,cash_session_id,attempt_no,cash_count_id,
              session_version_before,session_version_after,expected_amount,actual_amount,variance_amount,
              reason_code_id,note,outcome,approval_request_id,source_json,source_hash,closed_by)
            VALUES(${closingId},${actor.companyId},${id}::uuid,${attempt},${countId},${session.version_no},${after},
              ${expected}::numeric,${input.counted_amount}::numeric,${variance}::numeric,${reason?.id ?? null},
              ${input.note ?? null},${balanced ? 'CLOSED' : 'PENDING_APPROVAL'},${approvalRequestId},
              ${JSON.stringify(source)}::jsonb,${sourceHash},${actor.userId})`.execute(trx);

          const receipt: CashSessionCloseReceipt = {
            id,
            document_no: session.document_no,
            status: balanced ? 'CLOSED' : 'PENDING_APPROVAL',
            version_no: after,
            closing_id: closingId,
            attempt_no: attempt,
            expected_amount: expected,
            actual_amount: input.counted_amount,
            variance_amount: variance,
            approval_request_id: approvalRequestId,
            receipt_count: posted.size,
          };
          await this.audit.append(trx, {
            companyId: actor.companyId,
            actorUserId: actor.userId,
            actorType: 'USER',
            action: balanced ? 'cash.session.closed' : 'cash.session.closing_pending',
            entityType: 'cash_session',
            entityId: id,
            requestId: actor.requestId,
            branchId: session.branch_id,
            before: { status: session.status, version_no: session.version_no },
            after: json({ ...receipt, source_hash: sourceHash }),
          });
          // Pending: the approval request emits approval.requested (AC-CMD-13-01).
          if (balanced)
            await this.outbox.append(trx, {
              companyId: actor.companyId,
              aggregateType: 'cash_session',
              aggregateId: id,
              eventType: 'cash.session.closed',
              requestId: actor.requestId,
              payload: json(receipt),
            });
          await this.idempotency.complete(trx, {
            id: claim.id,
            actorId: actor.userId,
            responseCode: 200,
            responseJson: json(receipt),
            resourceType: 'cash_session',
            resourceId: id,
          });
          return receipt;
        });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error) {
        const code = String(error.code);
        if (['55P03', '40P01', '40001'].includes(code)) throw changed();
      }
      throw error;
    }
  }
}
