import { randomUUID } from 'node:crypto';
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

import { reasonCreateSchema, receiptSchema, type ReasonCreated } from './reason-code-creation.js';
export { reasonCreateSchema } from './reason-code-creation.js';
export type { ReasonCreated } from './reason-code-creation.js';

@Injectable()
export class ReasonCodeWriterService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async create(actor: ActorContext, key: string, body: unknown): Promise<ReasonCreated> {
    const input = reasonCreateSchema.parse(body);
    z.string().min(1).max(128).parse(key);
    try {
      return await this.db.transaction().execute(async (trx) => {
        const session = await sql<{ id: string }>`SELECT s.id FROM user_sessions s
          JOIN users u ON u.id=s.user_id AND u.company_id=s.company_id JOIN companies c ON c.id=s.company_id
          WHERE s.id=${actor.sessionId} AND s.user_id=${actor.userId} AND s.company_id=${actor.companyId}
            AND s.security_epoch=${actor.securityEpoch} AND s.status='ACTIVE' AND s.revoked_at IS NULL
            AND s.idle_expires_at>now() AND s.absolute_expires_at>now()
            AND u.active=true AND u.deleted_at IS NULL AND u.account_status='ACTIVE' AND c.active=true
          FOR UPDATE OF s,u`.execute(trx);
        if (!session.rows[0])
          throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Session is not active');
        if (!(await this.access.hasPermission(actor, 'admin.reason_code.create', trx)))
          throw new AppError(403, 'FORBIDDEN', 'Operation is not permitted');
        if (!(await this.access.hasCompanyScope(actor, trx)))
          throw new AppError(403, 'SCOPE_FORBIDDEN', 'Company scope is required');
        const claim = await this.idempotency.claim(trx, {
          companyId: actor.companyId,
          actorId: actor.userId,
          scope: 'admin.reason_code.create',
          key,
          requestHash: this.idempotency.requestHash({ actor: actor.userId, input }),
        });
        if (claim.replay) {
          const receipt = receiptSchema.safeParse(claim.responseJson);
          if (
            !receipt.success ||
            claim.resourceType !== 'reason_code' ||
            claim.resourceId !== receipt.data.id ||
            receipt.data.module !== input.module ||
            receipt.data.code !== input.code
          )
            throw new AppError(
              503,
              'DEPENDENCY_UNAVAILABLE',
              'Stored command receipt is unavailable',
            );
          const visible = await sql<{ id: string }>`SELECT id FROM reason_codes
            WHERE company_id=${actor.companyId} AND id=${receipt.data.id}::uuid AND deleted_at IS NULL`.execute(
            trx,
          );
          if (!visible.rows[0])
            throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Reason code was not found');
          return receipt.data;
        }
        // No default checker/conditions/activation schedule. An applicable policy always holds.
        const policy = await sql<{ id: string }>`SELECT p.id FROM approval_policies p
          WHERE p.company_id=${actor.companyId} AND p.action_code='admin.reason_code.create'
            AND p.active=true AND p.deleted_at IS NULL AND p.effective_from<=now()
            AND (p.effective_to IS NULL OR p.effective_to>now()) AND p.scope_type='COMPANY'
            AND (p.scope_id IS NULL OR p.scope_id=${actor.companyId}::uuid) FOR SHARE`.execute(trx);
        if (policy.rows.length)
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Configured approval is required',
            false,
            [
              {
                field: 'code',
                code: 'APPROVAL_REQUIRED',
                message: 'Use the configured approval workflow',
              },
            ],
            'APPROVAL_REQUIRED',
          );
        const id = randomUUID();
        const saved = (
          await sql<ReasonCreated>`INSERT INTO reason_codes
          (id,company_id,module,code,name,requires_note,requires_attachment,created_by,updated_by)
          VALUES (${id},${actor.companyId},${input.module},${input.code},${input.name},${input.requires_note},${input.requires_attachment},${actor.userId},${actor.userId})
          RETURNING id,module,code,version_no`.execute(trx)
        ).rows[0];
        const parsed = receiptSchema.safeParse(saved);
        if (
          !parsed.success ||
          parsed.data.id !== id ||
          parsed.data.module !== input.module ||
          parsed.data.code !== input.code
        )
          throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Reason code receipt is unavailable');
        const result = parsed.data;
        await this.audit.append(trx, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          action: 'admin.reason_code.created',
          entityType: 'reason_code',
          entityId: id,
          requestId: actor.requestId,
          after: {
            ...result,
            requires_note: input.requires_note,
            requires_attachment: input.requires_attachment,
          },
        });
        await this.outbox.append(trx, {
          companyId: actor.companyId,
          aggregateType: 'reason_code',
          aggregateId: id,
          eventType: 'admin.reason_code.created',
          requestId: actor.requestId,
          payload: { resource_id: id, version_no: 1, module: input.module, code: input.code },
        });
        await this.idempotency.complete(trx, {
          id: claim.id,
          actorId: actor.userId,
          responseCode: 201,
          responseJson: result,
          resourceType: 'reason_code',
          resourceId: id,
        });
        return result;
      });
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === '23505' &&
        'constraint' in error &&
        error.constraint === 'reason_codes_code_uq'
      )
        throw new AppError(409, 'CONFLICT', 'Reason code is unavailable', false, [
          {
            field: 'code',
            code: 'NOT_AVAILABLE',
            message: 'Choose another module/code combination',
          },
        ]);
      throw error;
    }
  }
}
