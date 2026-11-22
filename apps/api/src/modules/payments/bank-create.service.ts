import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { uuid } from './cash-payment-contract.js';

// PAY-NC-01a (Owner decision 2026-11-22, NC-02): the Owner adds the store's destination bank
// accounts through the menu, per Lock API `POST /banks` (module master.bank). The full account
// number is never stored: only `•••• 1234` (column account_no_masked), and no read projection
// returns even that. An account moves no money by itself; a transfer payment names it.
// Direct create like other masters; if an approval policy is configured for this action the direct
// path refuses instead of bypassing it.

const PERMISSION = 'master.bank.create';
type Trx = Transaction<DatabaseSchema>;
const text = (max: number) =>
  z
    .string()
    .transform((v) => v.normalize('NFC').trim().replace(/\s+/gu, ' '))
    .pipe(z.string().min(1).max(max));

export const bankCreateSchema = z
  .object({
    code: z
      .string()
      .trim()
      .toUpperCase()
      .pipe(
        z
          .string()
          .min(1)
          .max(32)
          .regex(/^[A-Z0-9][A-Z0-9_-]*$/u),
      ),
    // Bank name as the customer knows it, e.g. "BCA" or "Bank Mandiri".
    name: text(120),
    account_name: text(160),
    // Digits only (spaces/dashes allowed when typing); only the last four are kept.
    account_no: z
      .string()
      .transform((v) => v.replace(/[\s.-]/gu, ''))
      .pipe(z.string().regex(/^\d{5,34}$/u, 'Nomor rekening 5–34 angka')),
    branch_id: uuid.nullable().optional(),
  })
  .strict();

export const bankCreateReceipt = z
  .object({
    id: uuid,
    code: z.string().min(1).max(32),
    name: z.string().min(1).max(120),
    account_name: z.string().min(1).max(160),
    account_no_masked: z.string().regex(/^•••• \d{4}$/u),
    branch_id: uuid.nullable(),
    active: z.literal(true),
    version_no: z.literal(1),
  })
  .strict();
export type BankCreateReceipt = z.output<typeof bankCreateReceipt>;

export const maskAccountNo = (digits: string) => `•••• ${digits.slice(-4)}`;

@Injectable()
export class BankCreateService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async create(actor: ActorContext, key: string, body: unknown): Promise<BankCreateReceipt> {
    z.string().min(1).max(128).parse(key);
    const input = bankCreateSchema.parse(body);
    const masked = maskAccountNo(input.account_no);
    // The idempotency fingerprint never holds the full account number either.
    const fingerprint = {
      ...input,
      account_no: masked,
      account_hash: hashDigits(input.account_no),
    };
    try {
      return await this.db.transaction().execute(async (trx) => {
        await this.authority(trx, actor, input.branch_id ?? null);
        const claim = await this.idempotency.claim(trx, {
          companyId: actor.companyId,
          actorId: actor.userId,
          scope: PERMISSION,
          key,
          requestHash: this.idempotency.requestHash({ actor: actor.userId, input: fingerprint }),
        });
        if (claim.replay) {
          const receipt = bankCreateReceipt.safeParse(claim.responseJson);
          if (
            !receipt.success ||
            claim.resourceType !== 'bank' ||
            claim.resourceId !== receipt.data.id
          )
            throw new AppError(
              503,
              'DEPENDENCY_UNAVAILABLE',
              'Stored command receipt is unavailable',
            );
          return receipt.data;
        }
        await this.refuseWhenApprovalConfigured(trx, actor);
        if (input.branch_id) {
          const branch = await sql`SELECT id FROM branches WHERE company_id=${actor.companyId}
            AND id=${input.branch_id}::uuid AND active AND deleted_at IS NULL FOR SHARE`.execute(
            trx,
          );
          if (!branch.rows.length)
            throw AppError.validation('branch_id', 'NOT_AVAILABLE', 'Cabang tidak tersedia');
        }
        const id = randomUUID();
        const created = (
          await sql<unknown>`INSERT INTO banks(id,company_id,code,name,account_no_masked,account_name,
              branch_id,active,created_by,updated_by)
            VALUES(${id},${actor.companyId},${input.code},${input.name},${masked},${input.account_name},
              ${input.branch_id ?? null}::uuid,true,${actor.userId},${actor.userId})
            RETURNING id,code,name,account_name,account_no_masked,branch_id,active,version_no`.execute(
            trx,
          )
        ).rows[0];
        const parsed = bankCreateReceipt.safeParse(created);
        if (!parsed.success)
          throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Bank receipt is unavailable');
        const result = parsed.data;
        await this.audit.append(trx, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          action: 'master.bank.created',
          entityType: 'bank',
          entityId: id,
          requestId: actor.requestId,
          ...(result.branch_id ? { branchId: result.branch_id } : {}),
          before: null,
          after: result,
        });
        await this.outbox.append(trx, {
          companyId: actor.companyId,
          aggregateType: 'bank',
          aggregateId: id,
          eventType: 'master.bank.created',
          requestId: actor.requestId,
          payload: { resource_id: id, version_no: 1 },
        });
        await this.idempotency.complete(trx, {
          id: claim.id,
          actorId: actor.userId,
          responseCode: 201,
          responseJson: result,
          resourceType: 'bank',
          resourceId: id,
        });
        return result;
      });
    } catch (error) {
      throw duplicateCode(error);
    }
  }

  private async authority(trx: Trx, actor: ActorContext, branchId: string | null) {
    const session = await sql<{ id: string }>`SELECT s.id FROM user_sessions s
      JOIN users u ON u.id=s.user_id AND u.company_id=s.company_id JOIN companies c ON c.id=s.company_id
      WHERE s.id=${actor.sessionId} AND s.user_id=${actor.userId} AND s.company_id=${actor.companyId}
        AND s.security_epoch=${actor.securityEpoch} AND s.status='ACTIVE' AND s.revoked_at IS NULL
        AND s.idle_expires_at>now() AND s.absolute_expires_at>now()
        AND u.active=true AND u.deleted_at IS NULL AND u.account_status='ACTIVE' AND c.active=true
      FOR UPDATE OF s,u`.execute(trx);
    if (!session.rows[0]) throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Session is not active');
    if (!(await this.access.hasPermission(actor, PERMISSION, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Operation is not permitted');
    // Company-wide account: company scope; a branch account: that branch in scope.
    if (
      !this.access.isContextAllowed(
        await this.access.scopes(actor, trx),
        actor.companyId,
        branchId ?? undefined,
      )
    )
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Scope is required');
  }

  private async refuseWhenApprovalConfigured(trx: Trx, actor: ActorContext) {
    const policies = await sql<{ id: string }>`SELECT p.id FROM approval_policies p
      WHERE p.company_id=${actor.companyId} AND p.action_code=${PERMISSION} AND p.active=true
        AND p.deleted_at IS NULL AND p.effective_from<=now()
        AND (p.effective_to IS NULL OR p.effective_to>now()) FOR SHARE`.execute(trx);
    if (policies.rows.length)
      throw new AppError(409, 'STATE_CONFLICT', 'Configured approval is required', false);
  }
}

function hashDigits(digits: string) {
  // Distinguishes two different numbers with the same last four in the request fingerprint only.
  let h = 0n;
  for (const c of digits) h = (h * 131n + BigInt(c.charCodeAt(0))) % 1_000_000_007n;
  return h.toString(16);
}

function duplicateCode(error: unknown): unknown {
  if (
    error &&
    typeof error === 'object' &&
    'code' in error &&
    error.code === '23505' &&
    'constraint' in error &&
    typeof error.constraint === 'string' &&
    error.constraint.includes('code')
  )
    return new AppError(409, 'CONFLICT', 'Bank code is unavailable', false, [
      { field: 'code', code: 'NOT_AVAILABLE', message: 'Choose another code' },
    ]);
  return error;
}
