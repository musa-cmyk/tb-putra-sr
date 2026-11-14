import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { DocumentNumberService } from '../purchasing/document-number.service.js';
import { cashSessionHeaderSchema, type CashSessionHeader } from './cash-session-read.service.js';

const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
export const cashSessionOpenSchema = z
  .object({
    counter_id: uuid,
    opening_amount: z.string().regex(/^(0|[1-9]\d{0,16})\.\d{2}$/),
  })
  .strict();
const receiptSchema = cashSessionHeaderSchema.extend({
  status: z.literal('OPEN'),
  version_no: z.literal(1),
  actual_amount_cache: z.null(),
  variance_amount_cache: z.null(),
  closed_at: z.null(),
  closed_by: z.null(),
  reopen_count: z.literal(0),
});
type Trx = Transaction<DatabaseSchema>;
const changed = () =>
  new AppError(409, 'STATE_CONFLICT', 'Cash opening context is being changed', false);
@Injectable()
export class CashSessionOpenService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly numbers: DocumentNumberService,
  ) {}

  private async authority(trx: Trx, actor: ActorContext) {
    // The cashier row serializes this cashier's opens across sessions and counters.
    const row = (
      await sql<{ selected_branch_id: string | null; selected_counter_id: string | null }>`
      SELECT session.selected_branch_id,session.selected_counter_id FROM user_sessions session
      JOIN users u ON u.company_id=session.company_id AND u.id=session.user_id
      JOIN companies company ON company.id=session.company_id
      WHERE session.company_id=${actor.companyId} AND session.id=${actor.sessionId}
        AND session.user_id=${actor.userId} AND session.security_epoch=${actor.securityEpoch}
        AND session.status='ACTIVE' AND session.revoked_at IS NULL
        AND session.idle_expires_at>clock_timestamp() AND session.absolute_expires_at>clock_timestamp()
        AND u.active AND u.deleted_at IS NULL AND u.account_status='ACTIVE' AND company.active
      FOR UPDATE OF session,u NOWAIT`.execute(trx)
    ).rows[0];
    if (!row)
      throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Current authenticated session is required');
    if (!(await this.access.hasPermission(actor, 'cash.session.open', trx)))
      throw new AppError(403, 'FORBIDDEN', 'Cash session open permission is required');
    const context = z
      .object({ selected_branch_id: uuid.nullable(), selected_counter_id: uuid.nullable() })
      .strict()
      .safeParse(row);
    if (!context.success)
      throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Cash opening context is unavailable');
    return { ...context.data, scopes: await this.access.scopes(actor, trx) };
  }

  private async openingTime(
    trx: Trx,
    actor: ActorContext,
    branch: string,
    counterId: string,
  ): Promise<Date> {
    const captured = (
      await sql<{ opened_at: Date }>`SELECT clock_timestamp() AS opened_at`.execute(trx)
    ).rows[0]?.opened_at;
    if (!(captured instanceof Date) || !Number.isFinite(captured.getTime()))
      throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Opening timestamp is unavailable');
    const policies = await sql<{ id: string }>`SELECT p.id FROM approval_policies p
  WHERE p.company_id=${actor.companyId} AND p.action_code='cash.session.open'
    AND p.active AND p.deleted_at IS NULL AND p.effective_from<=${captured}
    AND (p.effective_to IS NULL OR p.effective_to>${captured})
    AND ((p.scope_type='COMPANY' AND (p.scope_id IS NULL OR p.scope_id=${actor.companyId}::uuid))
      OR (p.scope_type='BRANCH' AND p.scope_id=${branch}::uuid)
      OR (p.scope_type='COUNTER' AND p.scope_id=${counterId}::uuid)
      OR p.scope_type NOT IN ('COMPANY','BRANCH','COUNTER')) FOR SHARE OF p NOWAIT`.execute(trx);
    // Conditions are not guessed. Any applicable configuration holds until canonical
    // approval activation exists; unsupported scope configurations also fail closed.
    if (policies.rows.length)
      throw new AppError(
        409,
        'DEPENDENCY_UNAVAILABLE',
        'Configured opening approval is required',
        false,
        [
          {
            field: 'opening_amount',
            code: 'APPROVAL_REQUIRED',
            message: 'Cash session has not been opened',
          },
        ],
      );
    return captured;
  }

  async open(actor: ActorContext, key: string, body: unknown): Promise<CashSessionHeader> {
    const input = cashSessionOpenSchema.parse(body);
    z.string().min(1).max(128).parse(key);
    try {
      return await this.db.transaction().execute(async (trx) => {
        let authority = await this.authority(trx, actor);
        const claim = await this.idempotency.claim(trx, {
          companyId: actor.companyId,
          actorId: actor.userId,
          scope: 'cash.session.open',
          key,
          requestHash: this.idempotency.requestHash({ actor: actor.userId, input }),
        });
        if (claim.replay) {
          const receipt = receiptSchema.safeParse(claim.responseJson);
          if (
            !receipt.success ||
            claim.responseCode !== 201 ||
            claim.resourceType !== 'cash_session' ||
            claim.resourceId !== receipt.data.id ||
            receipt.data.cashier_id !== actor.userId ||
            receipt.data.counter_id !== input.counter_id ||
            receipt.data.opening_amount !== input.opening_amount ||
            receipt.data.expected_amount_cache !== input.opening_amount
          )
            throw new AppError(
              503,
              'DEPENDENCY_UNAVAILABLE',
              'Stored opening receipt is unavailable',
            );
          const row = (
            await sql<{
              branch_id: string;
              counter_id: string;
              cashier_id: string;
              opening_amount: string;
              document_no: string;
            }>`
            SELECT branch_id,counter_id,cashier_id,opening_amount::text,document_no FROM cash_sessions
            WHERE company_id=${actor.companyId} AND id=${receipt.data.id}::uuid FOR SHARE NOWAIT`.execute(
              trx,
            )
          ).rows[0];
          if (
            !row ||
            row.branch_id !== receipt.data.branch_id ||
            row.counter_id !== receipt.data.counter_id ||
            row.cashier_id !== actor.userId ||
            row.opening_amount !== receipt.data.opening_amount ||
            row.document_no !== receipt.data.document_no ||
            !this.access.isContextAllowed(
              authority.scopes,
              actor.companyId,
              row.branch_id,
              null,
              row.counter_id,
            )
          )
            throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Cash session not found');
          // Original receipt, not current state. No fresh active-parent/context or policy gate.
          return receipt.data;
        }
        const branch = authority.selected_branch_id;
        if (!branch || authority.selected_counter_id !== input.counter_id)
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Select the opening counter context first',
            false,
          );
        if (
          !this.access.isContextAllowed(
            authority.scopes,
            actor.companyId,
            branch,
            null,
            input.counter_id,
          )
        )
          throw new AppError(403, 'SCOPE_FORBIDDEN', 'Cash counter is outside current authority');
        const parent = (
          await sql<{ branch_id: string }>`SELECT counter.branch_id FROM counters counter
          JOIN branches branch ON branch.company_id=counter.company_id AND branch.id=counter.branch_id
          WHERE counter.company_id=${actor.companyId} AND counter.id=${input.counter_id}::uuid
            AND counter.branch_id=${branch}::uuid AND counter.active AND counter.deleted_at IS NULL
            AND branch.active AND branch.deleted_at IS NULL FOR SHARE OF counter,branch NOWAIT`.execute(
            trx,
          )
        ).rows[0];
        if (!parent || parent.branch_id !== branch)
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Active counter not found');
        authority = await this.authority(trx, actor);
        if (
          authority.selected_branch_id !== branch ||
          authority.selected_counter_id !== input.counter_id
        )
          throw changed();
        if (
          !this.access.isContextAllowed(
            authority.scopes,
            actor.companyId,
            branch,
            null,
            input.counter_id,
          )
        )
          throw new AppError(403, 'SCOPE_FORBIDDEN', 'Cash counter is outside current authority');
        const gate = (
          await sql<{
            locked: boolean;
          }>`SELECT cash_opening_policy_gate(${actor.companyId}::uuid) AS locked`.execute(trx)
        ).rows[0];
        if (gate?.locked !== true) throw changed();
        await this.openingTime(trx, actor, branch, input.counter_id);
        const unfinished = await sql<{
          id: string;
          counter_id: string;
        }>`SELECT id,counter_id FROM cash_sessions
          WHERE company_id=${actor.companyId} AND cashier_id=${actor.userId} AND status<>'CLOSED'
          ORDER BY id FOR UPDATE NOWAIT`.execute(trx);
        if (unfinished.rows.length)
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'An unfinished cashier session must be resolved first',
            false,
          );
        const id = randomUUID();
        const number = await this.numbers.allocate(trx, actor, branch, 'CASH_SESSION', id);
        if (!number.trim() || number.length > 64)
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Configured cash session numbering is invalid',
            false,
          );
        // Number allocation may wait. Revalidate expiry/authority and scheduled
        // opening policies at a fresh server capture before inserting the session.
        authority = await this.authority(trx, actor);
        if (
          authority.selected_branch_id !== branch ||
          authority.selected_counter_id !== input.counter_id
        )
          throw changed();
        if (
          !this.access.isContextAllowed(
            authority.scopes,
            actor.companyId,
            branch,
            null,
            input.counter_id,
          )
        )
          throw new AppError(403, 'SCOPE_FORBIDDEN', 'Cash counter is outside current authority');
        const captured = await this.openingTime(trx, actor, branch, input.counter_id);
        const row = (
          await sql<CashSessionHeader>`INSERT INTO cash_sessions
          (id,company_id,branch_id,counter_id,cashier_id,document_no,status,version_no,
           opening_amount,expected_amount_cache,actual_amount_cache,variance_amount_cache,
           opened_at,closed_at,closed_by,reopen_count,created_by,updated_by)
          VALUES (${id},${actor.companyId},${branch},${input.counter_id},${actor.userId},${number},'OPEN',1,
            ${input.opening_amount}::numeric,${input.opening_amount}::numeric,NULL,NULL,${captured},NULL,NULL,0,${actor.userId},${actor.userId})
          RETURNING id,branch_id,counter_id,cashier_id,document_no,status,version_no,opening_amount::text,
            expected_amount_cache::text,actual_amount_cache::text,variance_amount_cache::text,
            to_char(opened_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS opened_at,
            closed_at,closed_by,reopen_count`.execute(trx)
        ).rows[0];
        const parsed = receiptSchema.safeParse(row);
        if (
          !parsed.success ||
          parsed.data.id !== id ||
          parsed.data.branch_id !== branch ||
          parsed.data.counter_id !== input.counter_id ||
          parsed.data.cashier_id !== actor.userId ||
          parsed.data.document_no !== number ||
          parsed.data.opening_amount !== input.opening_amount ||
          parsed.data.expected_amount_cache !== input.opening_amount ||
          new Date(parsed.data.opened_at).getTime() !== captured.getTime()
        )
          throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Opening receipt is unavailable');
        const receipt = parsed.data;
        await this.audit.append(trx, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          action: 'cash.session.opened',
          entityType: 'cash_session',
          entityId: id,
          requestId: actor.requestId,
          branchId: branch,
          after: { ...receipt, opening_user_session_id: actor.sessionId },
        });
        await this.outbox.append(trx, {
          companyId: actor.companyId,
          aggregateType: 'cash_session',
          aggregateId: id,
          eventType: 'cash.session.opened',
          requestId: actor.requestId,
          payload: receipt,
        });
        await this.idempotency.complete(trx, {
          id: claim.id,
          actorId: actor.userId,
          responseCode: 201,
          responseJson: receipt,
          resourceType: 'cash_session',
          resourceId: id,
        });
        return receipt;
      });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error) {
        const code = String(error.code);
        if (['42P01', '42703', '42883'].includes(code))
          throw new AppError(
            503,
            'DEPENDENCY_UNAVAILABLE',
            'Canonical cash opening schema is unavailable',
          );
        if (['55P03', '40P01', '40001'].includes(code)) throw changed();
        if (
          code === '23505' &&
          'constraint' in error &&
          error.constraint === 'cash_sessions_unfinished_uq'
        )
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'An unfinished cashier session already exists',
            false,
          );
      }
      throw error;
    }
  }
}
