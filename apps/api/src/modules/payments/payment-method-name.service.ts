import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database } from '@tbpsr/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { paymentMethodRecord } from './payment-method-read.service.js';
import { uuid } from './cash-payment-contract.js';

export const paymentMethodNameInput = z
  .object({
    name: z
      .string()
      .transform((v) => v.normalize('NFC').trim().replace(/\s+/gu, ' '))
      .pipe(z.string().min(1).max(96)),
    comment: z.string().trim().min(1).max(2000),
    meaning_unchanged: z.literal(true),
    expected_version: z.number().int().positive().max(2147483647).optional(),
  })
  .strict();
export const paymentMethodNameReceipt = z
  .object({
    id: uuid,
    name: z.string().min(1).max(96),
    version_no: z.number().int().positive().max(2147483647),
  })
  .strict();
const contextSchema = z
  .object({
    selected_branch_id: uuid.nullable(),
    selected_warehouse_id: uuid.nullable(),
    selected_counter_id: uuid.nullable(),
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

@Injectable()
export class PaymentMethodNameService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async update(rawActor: ActorContext, rawId: string, key: string, expected: number, raw: unknown) {
    const actor = Object.freeze(actorSchema.parse(rawActor)),
      id = uuid.parse(rawId),
      input = paymentMethodNameInput.parse(raw);
    z.string().min(1).max(128).parse(key);
    z.number().int().positive().max(2147483646).parse(expected);
    if (input.expected_version !== undefined && input.expected_version !== expected)
      throw AppError.validation(
        'expected_version',
        'VERSION_MISMATCH',
        'Header and body versions must match',
      );
    const action = 'master.payment_method.update';
    try {
      return await this.db
        .transaction()
        .setIsolationLevel('serializable')
        .execute(async (trx) => {
          const authority = async () => {
            const result =
              await sql<unknown>`SELECT s.selected_branch_id,s.selected_warehouse_id,s.selected_counter_id
            FROM user_sessions s JOIN users u ON u.id=s.user_id AND u.company_id=s.company_id JOIN companies c ON c.id=s.company_id
            WHERE s.id=${actor.sessionId} AND s.user_id=${actor.userId} AND s.company_id=${actor.companyId}
              AND s.security_epoch=${actor.securityEpoch} AND s.status='ACTIVE' AND s.revoked_at IS NULL
              AND s.idle_expires_at>now() AND s.absolute_expires_at>now()
              AND u.active AND u.deleted_at IS NULL AND u.account_status='ACTIVE' AND c.active
            FOR UPDATE OF s,u NOWAIT`.execute(trx);
            if (result.rows.length !== 1)
              throw new AppError(
                401,
                'AUTH_SESSION_REVOKED',
                'Current authenticated session required',
              );
            const parsed = contextSchema.safeParse(result.rows[0]);
            if (!parsed.success)
              throw new AppError(
                503,
                'DEPENDENCY_UNAVAILABLE',
                'Current master context unavailable',
              );
            if (!(await this.access.hasPermission(actor, action, trx)))
              throw new AppError(403, 'FORBIDDEN', 'Payment method update permission required');
            const scopes = await this.access.scopes(actor, trx),
              c = parsed.data;
            if (
              !this.access.isContextAllowed(scopes, actor.companyId) ||
              !this.access.isContextAllowed(
                scopes,
                actor.companyId,
                c.selected_branch_id,
                c.selected_warehouse_id,
                c.selected_counter_id,
              )
            )
              throw new AppError(
                403,
                'SCOPE_FORBIDDEN',
                'Canonical global master requires company and current context authority',
              );
            return createHash('sha256')
              .update(
                JSON.stringify([
                  c,
                  scopes
                    .map(
                      (s) => `${s.source}:${s.source_id}:${s.scope_type}:${s.scope_id}:${s.effect}`,
                    )
                    .sort(),
                ]),
              )
              .digest('hex');
          };
          const binding = await authority();
          const rows =
            await sql<unknown>`SELECT m.id,m.company_id,m.code,m.name,m.method_type,m.requires_reference,m.creates_receivable,m.creates_deposit,m.settlement_account_code,m.active,m.version_no
          FROM payment_methods m WHERE m.company_id=${actor.companyId}::uuid AND m.id=${id}::uuid AND m.deleted_at IS NULL FOR UPDATE OF m NOWAIT`.execute(
              trx,
            );
          if (!rows.rows.length)
            throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Payment method not found');
          const current = z.array(paymentMethodRecord).length(1).safeParse(rows.rows);
          if (
            !current.success ||
            current.data[0]!.id !== id ||
            current.data[0]!.company_id !== actor.companyId
          )
            throw new AppError(
              503,
              'DEPENDENCY_UNAVAILABLE',
              'Canonical payment method metadata unavailable',
            );
          const before = current.data[0]!;
          const claim = await this.idempotency.claim(trx, {
            companyId: actor.companyId,
            actorId: actor.userId,
            scope: action,
            key,
            requestHash: this.idempotency.requestHash({
              actor: actor.userId,
              id,
              expected,
              ...input,
            }),
          });
          if (claim.replay) {
            const receipt = paymentMethodNameReceipt.safeParse(claim.responseJson);
            if (
              !receipt.success ||
              claim.resourceType !== 'payment_method' ||
              claim.resourceId !== id ||
              receipt.data.id !== id ||
              receipt.data.name !== input.name ||
              receipt.data.version_no !== expected + 1
            )
              throw new AppError(
                503,
                'DEPENDENCY_UNAVAILABLE',
                'Stored name correction receipt unavailable',
              );
            return receipt.data; // Current authority checked; this receipt does not execute another correction.
          }
          if (before.version_no !== expected)
            throw new AppError(409, 'VERSION_CONFLICT', 'Current resource version required');
          // A deactivated policy cannot turn an already pending immutable proposal
          // into a direct update or silently make its subject version stale.
          const open = await sql<{
            id: string;
          }>`SELECT id FROM approval_requests WHERE company_id=${actor.companyId} AND subject_type='payment_method' AND subject_id=${id}::uuid AND action_code=${action} AND status IN ('PENDING','IN_REVIEW') FOR SHARE NOWAIT`.execute(
            trx,
          );
          if (open.rows.length)
            throw new AppError(
              409,
              'STATE_CONFLICT',
              'A name correction proposal is still open',
              false,
              [
                {
                  field: 'name',
                  code: 'APPROVAL_REQUIRED',
                  message: 'Resolve the existing correction approval first',
                },
              ],
              'APPROVAL_REQUIRED',
            );
          // Global subject uses COMPANY resolution, as F0-B does. Conditions cannot be
          // safely evaluated without a rename adapter: any effective candidate blocks.
          const policies = await sql<{ id: string }>`SELECT p.id FROM approval_policies p
          WHERE p.company_id=${actor.companyId} AND p.module='master.payment_method' AND p.action_code=${action}
            AND p.active AND p.deleted_at IS NULL AND p.effective_from<=now() AND (p.effective_to IS NULL OR p.effective_to>now())
            AND p.scope_type='COMPANY' AND (p.scope_id IS NULL OR p.scope_id=${actor.companyId}::uuid) FOR SHARE`.execute(
            trx,
          );
          if (policies.rows.length)
            throw new AppError(
              409,
              'STATE_CONFLICT',
              'Configured approval is required',
              false,
              [
                {
                  field: 'name',
                  code: 'APPROVAL_REQUIRED',
                  message: 'Submit an explicit canonical name correction request',
                },
              ],
              'APPROVAL_REQUIRED',
            );
          const updated =
            await sql<unknown>`UPDATE payment_methods SET name=${input.name},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
          WHERE company_id=${actor.companyId}::uuid AND id=${id}::uuid AND version_no=${expected} AND deleted_at IS NULL RETURNING id,name,version_no`.execute(
              trx,
            );
          const result = z.array(paymentMethodNameReceipt).length(1).safeParse(updated.rows);
          if (
            !result.success ||
            result.data[0]!.id !== id ||
            result.data[0]!.name !== input.name ||
            result.data[0]!.version_no !== expected + 1
          )
            throw new AppError(
              409,
              'VERSION_CONFLICT',
              'Name correction result could not be verified',
            );
          const response = result.data[0]!;
          await this.audit.append(trx, {
            companyId: actor.companyId,
            actorUserId: actor.userId,
            actorType: 'USER',
            action: 'master.payment_method.updated',
            entityType: 'payment_method',
            entityId: id,
            requestId: actor.requestId,
            before: { name: before.name, version_no: before.version_no },
            after: {
              ...response,
              changed_fields: ['name'],
              comment: input.comment,
              meaning_unchanged: input.meaning_unchanged,
            },
          });
          await this.outbox.append(trx, {
            companyId: actor.companyId,
            aggregateType: 'payment_method',
            aggregateId: id,
            eventType: 'master.payment_method.updated',
            requestId: actor.requestId,
            payload: { changed_fields: ['name'], resource: response },
          });
          await this.idempotency.complete(trx, {
            id: claim.id,
            actorId: actor.userId,
            responseCode: 200,
            responseJson: response,
            resourceType: 'payment_method',
            resourceId: id,
          });
          if ((await authority()) !== binding)
            throw new AppError(409, 'STATE_CONFLICT', 'Name correction authority changed');
          return response; // The transaction commit resolves before any response is exposed.
        });
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
      if (['42P01', '42703', '42883'].includes(code))
        throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Name correction schema unavailable');
      if (['55P03', '40P01', '40001'].includes(code))
        throw new AppError(409, 'STATE_CONFLICT', 'Name correction state changed');
      throw error;
    }
  }
}
