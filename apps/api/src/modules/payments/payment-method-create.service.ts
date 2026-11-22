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

// SETUP-02 (Owner decision 2026-11-19, DEMO-B3a): an administrator creates the store's payment
// methods through the menu instead of SQL, per Lock API `POST /payment-methods`. The store uses
// cash, bank transfer, static QRIS and credit/terms (NEXT-04). A method alone moves no money: it
// becomes usable at a counter only through the approved cash context, and non-cash posting is a
// later stage. Direct create (no approval) like other masters; if an approval policy is configured
// for this action the direct path refuses instead of bypassing it.

export const CREATABLE_METHOD_TYPES = ['CASH', 'BANK_TRANSFER', 'QRIS', 'RECEIVABLE'] as const;
const PERMISSION = 'master.payment_method.create';
type Trx = Transaction<DatabaseSchema>;

export const paymentMethodCreateSchema = z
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
    name: z
      .string()
      .transform((v) => v.normalize('NFC').trim().replace(/\s+/gu, ' '))
      .pipe(z.string().min(1).max(96)),
    method_type: z.enum(CREATABLE_METHOD_TYPES),
  })
  .strict();

export const paymentMethodCreateReceipt = z
  .object({
    id: uuid,
    code: z.string().min(1).max(32),
    name: z.string().min(1).max(96),
    method_type: z.enum(CREATABLE_METHOD_TYPES),
    requires_reference: z.boolean(),
    creates_receivable: z.boolean(),
    active: z.literal(true),
    version_no: z.literal(1),
  })
  .strict();
export type PaymentMethodCreateReceipt = z.output<typeof paymentMethodCreateReceipt>;

/** Bank transfer and QRIS need the transfer/notification reference; credit creates a receivable. */
export function methodFlags(type: (typeof CREATABLE_METHOD_TYPES)[number]) {
  return {
    requires_reference: type === 'BANK_TRANSFER' || type === 'QRIS',
    creates_receivable: type === 'RECEIVABLE',
  };
}

@Injectable()
export class PaymentMethodCreateService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async create(
    actor: ActorContext,
    key: string,
    body: unknown,
  ): Promise<PaymentMethodCreateReceipt> {
    z.string().min(1).max(128).parse(key);
    const input = paymentMethodCreateSchema.parse(body);
    try {
      return await this.db.transaction().execute(async (trx) => {
        await this.authority(trx, actor);
        const claim = await this.idempotency.claim(trx, {
          companyId: actor.companyId,
          actorId: actor.userId,
          scope: PERMISSION,
          key,
          requestHash: this.idempotency.requestHash({ actor: actor.userId, input }),
        });
        if (claim.replay) {
          const receipt = paymentMethodCreateReceipt.safeParse(claim.responseJson);
          if (
            !receipt.success ||
            claim.resourceType !== 'payment_method' ||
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
        const id = randomUUID();
        const flags = methodFlags(input.method_type);
        const created = (
          await sql<unknown>`INSERT INTO payment_methods(id,company_id,code,name,method_type,
              requires_reference,creates_receivable,creates_deposit,active,created_by,updated_by)
            VALUES(${id},${actor.companyId},${input.code},${input.name},${input.method_type},
              ${flags.requires_reference},${flags.creates_receivable},false,true,${actor.userId},${actor.userId})
            RETURNING id,code,name,method_type,requires_reference,creates_receivable,active,version_no`.execute(
            trx,
          )
        ).rows[0];
        const parsed = paymentMethodCreateReceipt.safeParse(created);
        if (!parsed.success)
          throw new AppError(
            503,
            'DEPENDENCY_UNAVAILABLE',
            'Payment method receipt is unavailable',
          );
        const result = parsed.data;
        await this.audit.append(trx, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          action: 'master.payment_method.created',
          entityType: 'payment_method',
          entityId: id,
          requestId: actor.requestId,
          before: null,
          after: result,
        });
        await this.outbox.append(trx, {
          companyId: actor.companyId,
          aggregateType: 'payment_method',
          aggregateId: id,
          eventType: 'master.payment_method.created',
          requestId: actor.requestId,
          payload: { resource_id: id, version_no: 1, method_type: result.method_type },
        });
        await this.idempotency.complete(trx, {
          id: claim.id,
          actorId: actor.userId,
          responseCode: 201,
          responseJson: result,
          resourceType: 'payment_method',
          resourceId: id,
        });
        return result;
      });
    } catch (error) {
      throw duplicateCode(error);
    }
  }

  private async authority(trx: Trx, actor: ActorContext) {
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
    // A company-wide master: the actor needs the company itself in scope.
    if (!this.access.isContextAllowed(await this.access.scopes(actor, trx), actor.companyId))
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Company scope is required');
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
    return new AppError(409, 'CONFLICT', 'Payment method code is unavailable', false, [
      { field: 'code', code: 'NOT_AVAILABLE', message: 'Choose another code' },
    ]);
  return error;
}
