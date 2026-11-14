import type { Database } from '@tbpsr/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import type { AccessPolicyService } from '../identity-access/access-policy.service.js';
import type { ReceivableLedgerSnapshot } from './receivable-ledger-projection.js';
import {
  bindReceivableSnapshotContract,
  type ReceivableCaptureValidation,
} from './receivable-snapshot-contract.js';

const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const actorSchema = z
  .object({
    companyId: uuid,
    userId: uuid,
    sessionId: uuid,
    securityEpoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    requestId: z.string().min(1),
  })
  .strict();
const countText = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,15})$/)
  .refine(
    (value) =>
      /^(?:0|[1-9]\d{0,15})$/.test(value) && BigInt(value) <= BigInt(Number.MAX_SAFE_INTEGER),
  )
  .transform(Number);
const totalSchema = z.object({ row_count: countText, signed_total: z.string() }).strict();
const groupSchema = totalSchema.extend({ sales_invoice_id: uuid.nullable() });
type Entry = ReceivableLedgerSnapshot['entries'][number];
type Reconciled = Extract<ReceivableCaptureValidation, { status: 'RECONCILED' }>;
type Stage =
  | 'BEGIN'
  | 'AUTHORIZATION'
  | 'CUSTOMER'
  | 'CAPTURE_TIME'
  | 'ROWS'
  | 'TOTAL_CONTROL'
  | 'GROUP_CONTROL'
  | 'VALIDATION'
  | 'COMMIT';
type ReadUnknown = Readonly<{
  status: 'UNKNOWN';
  reason: 'SOURCE_UNAVAILABLE' | 'INVALID_SOURCE_DATA' | 'CAPTURE_REJECTED';
  stage: Stage;
  sql_state?: string;
  validation?: Extract<ReceivableCaptureValidation, { status: 'UNKNOWN' }>;
}>;
export type ReceivableCanonicalRead =
  (Reconciled & Readonly<{ entries: readonly Readonly<Entry>[] }>) | ReadUnknown;

class RejectedRead extends Error {
  constructor(readonly result: ReadUnknown) {
    super('Canonical receivable capture rejected');
  }
}
function invalid(stage: Stage): never {
  throw new RejectedRead({ status: 'UNKNOWN', reason: 'INVALID_SOURCE_DATA', stage });
}
const timestamp = (value: unknown): unknown =>
  value instanceof Date ? (Number.isFinite(value.getTime()) ? value.toISOString() : null) : value;
const sqlState = (error: unknown): string | undefined => {
  if (typeof error !== 'object' || error === null) return undefined;
  const code: unknown = Object.getOwnPropertyDescriptor(error, 'code')?.value;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
};

/**
 * Inactive PAY-07/PAY-08 customer capture primitive, NOT a registered endpoint.
 * actor must come from existing server authentication, never a client body.
 * Full-company visibility only: partial/DENY scope needs source attribution before
 * this adapter can safely expose a complete customer ledger. No credit decision.
 */
export class ReceivableCanonicalReader {
  constructor(
    private readonly db: Database,
    private readonly access: Pick<
      AccessPolicyService,
      'hasPermission' | 'scopes' | 'isContextAllowed'
    >,
  ) {}

  async captureCustomer(actor: ActorContext, customerId: string): Promise<ReceivableCanonicalRead> {
    const identity = actorSchema.safeParse(actor),
      customer = uuid.safeParse(customerId);
    if (!identity.success)
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Konteks server tidak sah.');
    if (!customer.success)
      throw AppError.validation('customer_id', 'UUID_REQUIRED', 'ID pelanggan tidak sah.');
    // Detach from mutable caller objects before any await; tenant never comes from a query/body filter.
    const serverActor: ActorContext = Object.freeze({ ...identity.data });
    const customerKey = customer.data;
    let stage: Stage = 'BEGIN';
    try {
      return await this.db
        .transaction()
        .setIsolationLevel('repeatable read')
        .setAccessMode('read only')
        .execute(async (trx): Promise<ReceivableCanonicalRead> => {
          stage = 'AUTHORIZATION';
          const session = await sql<{ id: string }>`SELECT s.id FROM users u
            JOIN user_sessions s ON s.company_id=u.company_id AND s.user_id=u.id
            WHERE u.company_id=${serverActor.companyId}::uuid AND u.id=${serverActor.userId}::uuid
              AND u.active AND u.account_status='ACTIVE' AND u.deleted_at IS NULL
              AND s.id=${serverActor.sessionId}::uuid AND s.status='ACTIVE' AND s.revoked_at IS NULL
              AND s.security_epoch=${serverActor.securityEpoch}
              AND s.absolute_expires_at>clock_timestamp() AND s.idle_expires_at>clock_timestamp()`.execute(
            trx,
          );
          if (!session.rows.length)
            throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Sesi aktif diperlukan.');
          const activeSession = z.object({ id: uuid }).strict().safeParse(session.rows[0]);
          if (
            session.rows.length !== 1 ||
            !activeSession.success ||
            activeSession.data.id !== serverActor.sessionId
          )
            invalid(stage);
          if (!(await this.access.hasPermission(serverActor, 'finance.receivable.read', trx)))
            throw new AppError(403, 'FORBIDDEN', 'Izin baca piutang diperlukan.');
          const scopes = await this.access.scopes(serverActor, trx);
          if (
            !this.access.isContextAllowed(scopes, serverActor.companyId) ||
            scopes.some((scope) => scope.effect === 'DENY')
          )
            throw new AppError(
              403,
              'SCOPE_FORBIDDEN',
              'Otoritas penuh ledger pelanggan belum dapat dibuktikan.',
            );

          stage = 'CUSTOMER';
          // No active/deleted filter: immutable financial history is not erased by master deactivation.
          const found = await sql<{
            id: string;
            company_id: string;
          }>`SELECT id,company_id FROM customers
            WHERE company_id=${serverActor.companyId}::uuid AND id=${customerKey}::uuid`.execute(
            trx,
          );
          if (!found.rows.length)
            throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Pelanggan tidak tersedia.');
          const parent = z.object({ id: uuid, company_id: uuid }).strict().safeParse(found.rows[0]);
          if (
            found.rows.length !== 1 ||
            !parent.success ||
            parent.data.id !== customerKey ||
            parent.data.company_id !== serverActor.companyId
          )
            invalid(stage);

          stage = 'CAPTURE_TIME';
          const clock = await sql<{
            captured_at: unknown;
          }>`SELECT clock_timestamp() AS captured_at`.execute(trx);
          const at = timestamp(clock.rows[0]?.captured_at);
          if (clock.rows.length !== 1 || typeof at !== 'string') invalid(stage);
          const bound = bindReceivableSnapshotContract({
            company_id: serverActor.companyId,
            customer_id: customerKey,
            captured_at: at,
          });
          if (bound.status !== 'BOUND') invalid(stage);

          stage = 'ROWS';
          const selected = await sql<
            Record<string, unknown>
          >`SELECT id,company_id,customer_id,posting_id,sequence_no,
            occurred_at,created_at,created_by,sales_invoice_id,payment_allocation_id,entry_type,
            amount_delta::text AS amount_delta,to_char(due_date,'YYYY-MM-DD') AS due_date,reference_type,reference_id
            FROM receivable_ledger WHERE company_id=${serverActor.companyId}::uuid AND customer_id=${customerKey}::uuid
            ORDER BY posting_id,sequence_no,id`.execute(trx);
          const entries = selected.rows.map((row) => ({
            ...row,
            occurred_at: timestamp(row.occurred_at),
            created_at: timestamp(row.created_at),
          }));

          // Separate source queries, never aggregates of `entries` or exposure_cache.
          stage = 'TOTAL_CONTROL';
          const total = await sql<unknown>`SELECT count(*)::text AS row_count,
            coalesce(sum(amount_delta),0.00::numeric)::text AS signed_total FROM receivable_ledger
            WHERE company_id=${serverActor.companyId}::uuid AND customer_id=${customerKey}::uuid`.execute(
            trx,
          );
          const totalControl = totalSchema.safeParse(total.rows[0]);
          if (total.rows.length !== 1 || !totalControl.success) invalid(stage);

          stage = 'GROUP_CONTROL';
          const groups = await sql<unknown>`SELECT sales_invoice_id,count(*)::text AS row_count,
            sum(amount_delta)::text AS signed_total FROM receivable_ledger
            WHERE company_id=${serverActor.companyId}::uuid AND customer_id=${customerKey}::uuid
            GROUP BY sales_invoice_id ORDER BY sales_invoice_id NULLS FIRST`.execute(trx);
          const groupControls = z.array(groupSchema).safeParse(groups.rows);
          if (!groupControls.success) invalid(stage);

          stage = 'VALIDATION';
          const validation = bound.validate({
            status: 'AVAILABLE',
            rows: { view: bound.view, entries },
            controls: { view: bound.view, ...totalControl.data, groups: groupControls.data },
          });
          if (validation.status === 'UNKNOWN')
            throw new RejectedRead({
              status: 'UNKNOWN',
              reason: 'CAPTURE_REJECTED',
              stage,
              validation,
            });
          // Every entry has passed the existing complete row schema; detach/freeze historical row values.
          const capturedEntries = Object.freeze(
            entries.map((entry) => Object.freeze(entry as Entry)),
          );
          stage = 'COMMIT';
          return { ...validation, entries: capturedEntries };
        });
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (error instanceof RejectedRead) return error.result;
      const code = sqlState(error);
      // No raw SQL, driver messages, values, connection strings or automatic retry.
      return {
        status: 'UNKNOWN',
        reason: 'SOURCE_UNAVAILABLE',
        stage,
        ...(code ? { sql_state: code } : {}),
      };
    }
  }
}
