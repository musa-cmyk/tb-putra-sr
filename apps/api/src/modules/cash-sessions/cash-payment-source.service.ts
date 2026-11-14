import { Injectable } from '@nestjs/common';
import type { DatabaseSchema } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { CASH_CUTOFF_MAX_ENTRIES } from './cash-ledger-cutoff.js';

const uuid = z.string().uuid();
const receiptHeader = z
  .object({
    id: uuid,
    company_id: uuid,
    branch_id: uuid,
    cash_session_id: uuid,
    status: z.enum(['DRAFT', 'PENDING_VERIFICATION', 'VERIFIED', 'POSTED', 'FAILED', 'REVERSED']),
    version_no: z.number().int().positive(),
  })
  .strict();
const ownerHeader = z
  .object({
    id: uuid,
    company_id: uuid,
    branch_id: uuid,
    counter_id: uuid,
    cashier_id: uuid,
    status: z.string(),
    version_no: z.number().int().positive(),
  })
  .strict();
type Trx = Transaction<DatabaseSchema>;
const unavailable = () =>
  new AppError(
    503,
    'DEPENDENCY_UNAVAILABLE',
    'Canonical payment source observation is unavailable',
  );
const changed = () =>
  new AppError(409, 'STATE_CONFLICT', 'Cash payment source context is being changed', false);

@Injectable()
export class CashPaymentSourceService {
  constructor(private readonly access: AccessPolicyService) {}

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
    if (!row)
      throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Current authenticated session is required');
    if (!(await this.access.hasPermission(actor, 'cash.session.close', trx)))
      throw new AppError(403, 'FORBIDDEN', 'Cash closing authority is required');
    return { ...row, scopes: await this.access.scopes(actor, trx) };
  }

  // A transaction participant for a future close command, not an HTTP endpoint or a completeness authority.
  // FOR UPDATE requires the caller's command transaction; this method writes no business rows.
  async observeLinkedHeaders(
    trx: Trx,
    actor: ActorContext,
    sessionId: string,
    expectedVersion: number,
  ) {
    uuid.parse(sessionId);
    z.number().int().positive().parse(expectedVersion);
    try {
      const authority = await this.authority(trx, actor);
      const raw = (
        await sql`SELECT s.id,s.company_id,s.branch_id,s.counter_id,s.cashier_id,s.status,s.version_no
        FROM cash_sessions s WHERE s.company_id=${actor.companyId} AND s.id=${sessionId}::uuid
        FOR UPDATE OF s NOWAIT`.execute(trx)
      ).rows[0];
      if (!raw) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Cash session not found');
      const parsed = ownerHeader.safeParse(raw);
      if (!parsed.success) throw unavailable();
      const owner = parsed.data;
      if (
        owner.id !== sessionId ||
        owner.company_id !== actor.companyId ||
        owner.cashier_id !== actor.userId ||
        !this.access.isContextAllowed(
          authority.scopes,
          actor.companyId,
          owner.branch_id,
          null,
          owner.counter_id,
        )
      )
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Cash session not found');
      if (owner.version_no !== expectedVersion)
        throw new AppError(409, 'VERSION_CONFLICT', 'Current cash session version is required');
      if (
        owner.status !== 'CLOSING' ||
        authority.selected_branch_id !== owner.branch_id ||
        authority.selected_counter_id !== owner.counter_id
      )
        throw changed();
      // Only an explicit canonical receipt/session FK binding counts. No matching by date, sales intent,
      // cashier name, branch alone or outbox publication state. A zero result is not source completeness.
      const selected = (
        await sql`SELECT r.id,r.company_id,r.branch_id,r.cash_session_id,r.status,r.version_no
        FROM payment_receipts r WHERE r.company_id=${actor.companyId} AND r.cash_session_id=${sessionId}::uuid
        ORDER BY r.id LIMIT ${CASH_CUTOFF_MAX_ENTRIES + 1} FOR UPDATE OF r NOWAIT`.execute(trx)
      ).rows;
      const rows = z.array(receiptHeader).max(CASH_CUTOFF_MAX_ENTRIES).safeParse(selected);
      if (
        !rows.success ||
        new Set(rows.data.map((r) => r.id)).size !== rows.data.length ||
        rows.data.some(
          (r) =>
            r.company_id !== actor.companyId ||
            r.cash_session_id !== sessionId ||
            r.branch_id !== owner.branch_id,
        )
      )
        throw unavailable();
      const capture = (
        await sql<{ observed_at: Date }>`SELECT clock_timestamp() AS observed_at`.execute(trx)
      ).rows[0]?.observed_at;
      if (!(capture instanceof Date) || !Number.isFinite(capture.getTime())) throw unavailable();
      const fresh = await this.authority(trx, actor);
      if (
        fresh.selected_branch_id !== owner.branch_id ||
        fresh.selected_counter_id !== owner.counter_id ||
        !this.access.isContextAllowed(
          fresh.scopes,
          actor.companyId,
          owner.branch_id,
          null,
          owner.counter_id,
        )
      )
        throw changed();
      const headers = rows.data.map((row) =>
        Object.freeze({ id: row.id, status: row.status, version_no: row.version_no }),
      );
      return Object.freeze({
        source: 'PAYMENT_RECEIPTS' as const,
        coverage: 'LINKED_HEADERS_ONLY' as const,
        company_id: actor.companyId,
        cash_session_id: sessionId,
        session_version: owner.version_no,
        observed_at: capture.toISOString(),
        receipts: Object.freeze(headers),
        receipt_count: headers.length,
        // Factual nonterminal/failed header observations, not a new rule that all drafts are critical.
        not_posted_or_reversed_count: headers.filter(
          (r) => r.status !== 'POSTED' && r.status !== 'REVERSED',
        ).length,
        posting_completeness: 'UNKNOWN' as const,
        writer_barrier_coverage: 'UNBOUND' as const,
        ledger_link_reconciliation: 'UNAVAILABLE' as const,
        closing_status: 'BLOCKED' as const,
        close_eligible: false as const,
      });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error) {
        // Propagate failure to the owner transaction; do not swallow a PostgreSQL error and commit an
        // already-aborted transaction as a fabricated empty observation.
        if (['42P01', '42703', '42883'].includes(String(error.code))) throw unavailable();
        if (['55P03', '40P01', '40001'].includes(String(error.code))) throw changed();
      }
      throw error;
    }
  }
}
