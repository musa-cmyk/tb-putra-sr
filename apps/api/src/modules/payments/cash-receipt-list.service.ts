import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database } from '@tbpsr/database';
import { sql, type RawBuilder } from 'kysely';
import { z } from 'zod';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { cashSessionScope } from '../cash-sessions/cash-session-read.service.js';
import { CashPaymentPostService } from './cash-payment-post.service.js';
import { positiveMoney, uuid } from './cash-payment-contract.js';
export const receiptListQuery = z
  .object({
    page_size: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).max(2048).optional(),
    document_no: z.string().min(1).max(64).optional(),
    invoice_document_no: z.string().min(1).max(64).optional(),
    method_code: z.string().min(1).max(32).optional(),
    customer_id: uuid.optional(),
    status: z
      .enum(['DRAFT', 'PENDING_VERIFICATION', 'VERIFIED', 'POSTED', 'FAILED', 'REVERSED'])
      .optional(),
    received_from: z
      .string()
      .datetime({ offset: true })
      .transform((v) => new Date(v).toISOString())
      .optional(),
    received_to: z
      .string()
      .datetime({ offset: true })
      .transform((v) => new Date(v).toISOString())
      .optional(),
  })
  .strict()
  .refine((v) => !v.received_from || !v.received_to || v.received_from < v.received_to, {
    path: ['received_to'],
    message: 'Exclusive end must follow start',
  });
export const receiptListHeader = z
  .object({
    id: uuid,
    branch_id: uuid,
    counter_id: uuid,
    customer_id: uuid,
    document_no: z.string().min(1).max(64),
    invoice_document_no: z.string().min(1).max(64),
    method_code: z.string().min(1).max(32),
    method_name: z.string().min(1).max(96),
    received_at: z.string().datetime({ offset: true }),
    status: z.enum(['DRAFT', 'PENDING_VERIFICATION', 'VERIFIED', 'POSTED', 'FAILED', 'REVERSED']),
    version_no: z.number().int().positive(),
    total_amount: positiveMoney,
    // PAY-LIST-02: cash receipts and transfer/QRIS receipts share the list.
    payment_kind: z.enum(['CASH', 'NONCASH']),
  })
  .strict();
const row = receiptListHeader.extend({ company_id: uuid });
const cursorSchema = z
  .object({
    binding: z.string().regex(/^[a-f0-9]{64}$/),
    received_at: z.string().datetime({ offset: true }),
    id: uuid,
  })
  .strict();
const actorSchema = z
  .object({
    companyId: uuid,
    userId: uuid,
    sessionId: uuid,
    securityEpoch: z.number().int().nonnegative(),
    requestId: z.string().min(1),
  })
  .strict();
const invalidCursor = () =>
  AppError.validation(
    'cursor',
    'INVALID_CURSOR',
    'Refresh first page after context/filter changes',
  );
@Injectable()
export class CashReceiptListService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly authority: CashPaymentPostService,
  ) {}
  async list(rawActor: ActorContext, raw: unknown) {
    const actor = Object.freeze(actorSchema.parse(rawActor)),
      { cursor: rawCursor, ...filters } = receiptListQuery.parse(raw);
    try {
      return await this.db
        .transaction()
        .setIsolationLevel('read committed')
        .execute(async (trx) => {
          const auth = await this.authority.authority(trx, actor, 'payment.receipt.read');
          const bind = (a: typeof auth) =>
            createHash('sha256')
              .update(
                JSON.stringify({
                  actor: [actor.companyId, actor.userId, actor.sessionId, actor.securityEpoch],
                  context: [a.selected_branch_id, a.selected_counter_id],
                  filters,
                  scopes: a.scopes
                    .map(
                      (s) => `${s.source}:${s.source_id}:${s.scope_type}:${s.scope_id}:${s.effect}`,
                    )
                    .sort(),
                }),
              )
              .digest('hex');
          const binding = bind(auth);
          let cursor: z.output<typeof cursorSchema> | undefined;
          if (rawCursor) {
            try {
              cursor = cursorSchema.parse(
                JSON.parse(Buffer.from(rawCursor, 'base64url').toString('utf8')),
              );
            } catch {
              throw invalidCursor();
            }
            if (cursor.binding !== binding) throw invalidCursor();
          }
          const where: RawBuilder<boolean>[] = [
            sql<boolean>`r.company_id=${actor.companyId}::uuid`,
            cashSessionScope(actor.companyId, auth.scopes),
          ];
          if (filters.document_no) where.push(sql<boolean>`r.document_no=${filters.document_no}`);
          if (filters.invoice_document_no)
            where.push(sql<boolean>`i.document_no=${filters.invoice_document_no}`);
          if (filters.method_code) where.push(sql<boolean>`d.method_code=${filters.method_code}`);
          if (filters.customer_id)
            where.push(sql<boolean>`r.customer_id=${filters.customer_id}::uuid`);
          if (filters.status) where.push(sql<boolean>`r.status=${filters.status}`);
          if (filters.received_from)
            where.push(sql<boolean>`r.received_at>=${filters.received_from}::timestamptz`);
          if (filters.received_to)
            where.push(sql<boolean>`r.received_at<${filters.received_to}::timestamptz`);
          if (cursor)
            where.push(
              sql<boolean>`(r.received_at,r.id)<(${cursor.received_at}::timestamptz,${cursor.id}::uuid)`,
            );
          const capture = (
            await sql<{ captured_at: unknown }>`SELECT clock_timestamp() AS captured_at`.execute(
              trx,
            )
          ).rows[0]?.captured_at;
          if (!(capture instanceof Date) || !Number.isFinite(capture.getTime()))
            throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Receipt capture time unavailable');
          const result =
            await sql<unknown>`SELECT r.company_id,r.id,r.branch_id,s.counter_id,r.customer_id,r.document_no,
    i.document_no AS invoice_document_no,d.method_code,d.method_name,r.payment_kind,
    to_char(r.received_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS received_at,
    r.status,r.version_no,r.total_amount::text FROM (
      SELECT p.*,cs.counter_id AS receipt_counter_id,cd.sales_invoice_id AS receipt_invoice_id,
        cd.method_code AS receipt_method_code,cd.method_name AS receipt_method_name,'CASH' AS payment_kind
      FROM payment_receipts p
      JOIN payment_cash_drafts cd ON cd.company_id=p.company_id AND cd.payment_receipt_id=p.id
      JOIN cash_sessions cs ON cs.company_id=p.company_id AND cs.id=p.cash_session_id AND cs.branch_id=p.branch_id
      UNION ALL
      -- PAY-LIST-02: transfer/QRIS receipts (PAY-NC-01b) have no drawer; counter from the draft.
      SELECT p.*,nd.counter_id,nd.sales_invoice_id,m.code,m.name,'NONCASH'
      FROM payment_receipts p
      JOIN payment_noncash_drafts nd ON nd.company_id=p.company_id AND nd.payment_receipt_id=p.id
      JOIN payment_methods m ON m.company_id=nd.company_id AND m.id=nd.payment_method_id
      JOIN counters c ON c.company_id=nd.company_id AND c.id=nd.counter_id AND c.branch_id=p.branch_id
    ) r
    CROSS JOIN LATERAL (SELECT r.branch_id,r.receipt_counter_id AS counter_id) s
    CROSS JOIN LATERAL (SELECT r.receipt_method_code AS method_code,r.receipt_method_name AS method_name) d
    JOIN sales_invoices i ON i.company_id=r.company_id AND i.id=r.receipt_invoice_id AND i.customer_id=r.customer_id AND i.branch_id=r.branch_id
    WHERE ${sql.join(where, sql` AND `)} ORDER BY r.received_at DESC,r.id DESC LIMIT ${filters.page_size + 1}`.execute(
              trx,
            );
          const rows = z
            .array(row)
            .max(filters.page_size + 1)
            .safeParse(result.rows);
          if (
            !rows.success ||
            rows.data.some(
              (r) =>
                r.company_id !== actor.companyId ||
                !this.access.isContextAllowed(
                  auth.scopes,
                  actor.companyId,
                  r.branch_id,
                  null,
                  r.counter_id,
                ),
            )
          )
            throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Scoped receipt headers unavailable');
          const fresh = await this.authority.authority(trx, actor, 'payment.receipt.read');
          if (bind(fresh) !== binding)
            throw new AppError(
              409,
              'STATE_CONFLICT',
              'Receipt authority changed during read',
              false,
            );
          const items = rows.data
              .slice(0, filters.page_size)
              .map(({ company_id: _company, ...v }) => v),
            last = items.at(-1);
          return {
            items,
            next:
              result.rows.length > filters.page_size && last
                ? Buffer.from(
                    JSON.stringify({ binding, received_at: last.received_at, id: last.id }),
                  ).toString('base64url')
                : null,
            dataAsOf: capture.toISOString(),
            coverage: 'INVOICE_RECEIPT_SLICE' as const,
            consistency: 'LIVE_KEYSET_READ' as const,
          };
        });
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
      if (['42P01', '42703', '42883'].includes(code))
        throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Receipt slice schema unavailable');
      if (['55P03', '40P01', '40001'].includes(code))
        throw new AppError(409, 'STATE_CONFLICT', 'Receipt read state changed', false);
      throw error;
    }
  }
}
