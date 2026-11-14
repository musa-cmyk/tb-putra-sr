import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { DatabaseSchema } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import {
  CASH_CUTOFF_MAX_ENTRIES,
  physicalCashAmount,
  reconstructCashCutoff,
} from './cash-ledger-cutoff.js';

const uuid = z.string().uuid();
export const closingCountInput = z
  .object({
    expected_version: z.number().int().positive(),
    count_type: z.literal('CLOSING'),
    counted_amount: physicalCashAmount,
  })
  .strict();
const ownerSchema = z
  .object({
    id: uuid,
    company_id: uuid,
    branch_id: uuid,
    counter_id: uuid,
    cashier_id: uuid,
    status: z.enum(['OPEN', 'CLOSING', 'PENDING_APPROVAL', 'CLOSED', 'REOPENED']),
    version_no: z.number().int().positive(),
    opening_amount: physicalCashAmount,
  })
  .strict();
type Trx = Transaction<DatabaseSchema>;
const unavailable = () =>
  new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Canonical cash count foundation is unavailable');
const changed = () =>
  new AppError(409, 'STATE_CONFLICT', 'Cash count context is being changed', false);

function receipt(
  id: string,
  amount: string,
  by: string,
  cutoff: ReturnType<typeof reconstructCashCutoff>,
) {
  return {
    id,
    cash_session_id: cutoff.basis.cash_session_id,
    count_type: 'CLOSING' as const,
    counted_amount: amount,
    counted_by: by,
    occurred_at: cutoff.basis.captured_at,
    basis_hash: cutoff.basis_hash,
    cash_ledger_amount: cutoff.cash_ledger_amount,
    entry_count: cutoff.entry_count,
    session_version: cutoff.basis.session_version + 1,
    coverage: 'CASH_LEDGER_ONLY' as const,
    source_reconciliation: 'UNAVAILABLE' as const,
    closing_status: 'BLOCKED' as const,
    close_eligible: false as const,
  };
}
@Injectable()
export class CashCountCaptureService {
  constructor(
    private readonly access: AccessPolicyService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  private async authority(trx: Trx, actor: ActorContext) {
    const row = (
      await sql<{
        selected_branch_id: string | null;
        selected_counter_id: string | null;
      }>`SELECT session.selected_branch_id,session.selected_counter_id
      FROM user_sessions session JOIN users u ON u.company_id=session.company_id AND u.id=session.user_id
      JOIN companies company ON company.id=session.company_id
      WHERE session.company_id=${actor.companyId} AND session.id=${actor.sessionId} AND session.user_id=${actor.userId}
        AND session.security_epoch=${actor.securityEpoch} AND session.status='ACTIVE' AND session.revoked_at IS NULL
        AND session.idle_expires_at>clock_timestamp() AND session.absolute_expires_at>clock_timestamp()
        AND u.active AND u.deleted_at IS NULL AND u.account_status='ACTIVE' AND company.active
      FOR UPDATE OF session,u NOWAIT`.execute(trx)
    ).rows[0];
    if (!row) throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Current session is required');
    if (!(await this.access.hasPermission(actor, 'cash.count.create', trx)))
      throw new AppError(403, 'FORBIDDEN', 'Cash count authority is required');
    return { ...row, scopes: await this.access.scopes(actor, trx) };
  }

  // Internal transaction participant, NOT a standalone endpoint or count/close lifecycle command.
  // A future canonical command owns commit, response, cutoff state transition and source/approval gates.
  async capture(trx: Trx, actor: ActorContext, sessionId: string, key: string, body: unknown) {
    uuid.parse(sessionId);
    z.string().min(1).max(128).parse(key);
    const input = closingCountInput.parse(body);
    try {
      await this.authority(trx, actor);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'cash.count.capture',
        key,
        requestHash: this.idempotency.requestHash({ actor: actor.userId, sessionId, input }),
      });
      const authority = await this.authority(trx, actor);
      const raw = (
        await sql`SELECT s.id,s.company_id,s.branch_id,s.counter_id,s.cashier_id,s.status,s.version_no,s.opening_amount::text
        FROM cash_sessions s WHERE s.company_id=${actor.companyId} AND s.id=${sessionId}::uuid FOR UPDATE OF s NOWAIT`.execute(
          trx,
        )
      ).rows[0];
      if (!raw) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Cash session not found');
      const parsed = ownerSchema.safeParse(raw);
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
      if (claim.replay) {
        if (claim.responseCode !== 201 || claim.resourceType !== 'cash_count' || !claim.resourceId)
          throw unavailable();
        const saved = (
          await sql<{
            id: string;
            company_id: string;
            cash_session_id: string;
            count_type: string;
            counted_amount: string;
            counted_by: string;
            occurred_at: string;
            basis_json: unknown;
            basis_hash: string;
          }>`
          SELECT id,company_id,cash_session_id,count_type,counted_amount::text,counted_by,
            to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS occurred_at,basis_json,basis_hash
          FROM cash_counts WHERE company_id=${actor.companyId} AND id=${claim.resourceId}::uuid FOR SHARE NOWAIT`.execute(
            trx,
          )
        ).rows[0];
        if (
          !saved ||
          !uuid.safeParse(saved.id).success ||
          saved.id !== claim.resourceId ||
          saved.company_id !== actor.companyId ||
          saved.cash_session_id !== sessionId ||
          saved.count_type !== 'CLOSING' ||
          saved.counted_amount !== input.counted_amount ||
          saved.counted_by !== actor.userId
        )
          throw unavailable();
        const cutoff = reconstructCashCutoff(saved.basis_json);
        if (
          cutoff.basis_hash !== saved.basis_hash ||
          cutoff.basis.company_id !== actor.companyId ||
          cutoff.basis.cash_session_id !== sessionId ||
          cutoff.basis.branch_id !== owner.branch_id ||
          cutoff.basis.counter_id !== owner.counter_id ||
          cutoff.basis.cashier_id !== actor.userId ||
          cutoff.basis.opening_amount !== owner.opening_amount ||
          cutoff.basis.session_version !== input.expected_version ||
          cutoff.basis.captured_at !== saved.occurred_at
        )
          throw unavailable();
        const result = receipt(saved.id, saved.counted_amount, saved.counted_by, cutoff);
        if (
          this.idempotency.requestHash(claim.responseJson) !== this.idempotency.requestHash(result)
        )
          throw unavailable();
        return result;
      }
      if (owner.version_no !== input.expected_version)
        throw new AppError(409, 'VERSION_CONFLICT', 'Current cash session version is required');
      // This participant is called after canonical initiation of CLOSING, never initiates it itself.
      if (owner.status !== 'CLOSING')
        throw new AppError(409, 'STATE_CONFLICT', 'Canonical closing initiation is required');
      if (
        authority.selected_branch_id !== owner.branch_id ||
        authority.selected_counter_id !== owner.counter_id
      )
        throw changed();
      const rows = (
        await sql`SELECT id,company_id,cash_session_id,posting_id,sequence_no,
        to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
        to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
        created_by,movement_type,amount_delta::text,reference_type,reference_id,reason_code_id,attachment_id
        FROM cash_movements WHERE company_id=${actor.companyId} AND cash_session_id=${sessionId}::uuid
        ORDER BY posting_id,sequence_no,id LIMIT ${CASH_CUTOFF_MAX_ENTRIES + 1}`.execute(trx)
      ).rows;
      const captured = (
        await sql<{ captured_at: Date }>`SELECT clock_timestamp() AS captured_at`.execute(trx)
      ).rows[0]?.captured_at;
      if (!(captured instanceof Date) || !Number.isFinite(captured.getTime())) throw unavailable();
      const cutoff = reconstructCashCutoff({
        format: 'cash-ledger-cutoff-v1',
        company_id: actor.companyId,
        cash_session_id: sessionId,
        branch_id: owner.branch_id,
        counter_id: owner.counter_id,
        cashier_id: actor.userId,
        session_version: owner.version_no,
        opening_amount: owner.opening_amount,
        captured_at: captured.toISOString(),
        entries: rows,
        coverage: 'CASH_LEDGER_ONLY',
        source_reconciliation: 'UNAVAILABLE',
      });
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
      const id = randomUUID();
      const result = receipt(id, input.counted_amount, actor.userId, cutoff);
      await sql`INSERT INTO cash_counts (id,company_id,cash_session_id,count_type,counted_amount,counted_by,occurred_at,basis_json,basis_hash)
        VALUES (${id},${actor.companyId},${sessionId},'CLOSING',${input.counted_amount}::numeric,${actor.userId},${captured},${JSON.stringify(cutoff.basis)}::jsonb,${cutoff.basis_hash})`.execute(
        trx,
      );
      const updated = (
        await sql<{
          version_no: number;
        }>`UPDATE cash_sessions SET version_no=version_no+1,updated_at=${captured},updated_by=${actor.userId}
        WHERE company_id=${actor.companyId} AND id=${sessionId}::uuid AND version_no=${input.expected_version} AND status='CLOSING' RETURNING version_no`.execute(
          trx,
        )
      ).rows[0];
      if (updated?.version_no !== result.session_version) throw changed();
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'cash.count.recorded',
        entityType: 'cash_count',
        entityId: id,
        requestId: actor.requestId,
        branchId: owner.branch_id,
        after: result,
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'cash_session',
        aggregateId: sessionId,
        eventType: 'cash.count.recorded',
        requestId: actor.requestId,
        payload: result,
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: result,
        resourceType: 'cash_count',
        resourceId: id,
      });
      return result;
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error) {
        if (['42P01', '42703', '42883'].includes(String(error.code))) throw unavailable();
        if (['55P03', '40P01', '40001'].includes(String(error.code))) throw changed();
      }
      throw error;
    }
  }
}
