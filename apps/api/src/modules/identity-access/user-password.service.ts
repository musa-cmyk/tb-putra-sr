import { Inject, Injectable } from '@nestjs/common';
import type { ApiConfig } from '@tbpsr/config';
import type { Database, JsonValue } from '@tbpsr/database';
import { hashPassword, hmacHex } from '@tbpsr/security';
import { sql } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE, SERVER_CONFIG } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { assertAcceptablePassword } from '../authentication/password-policy.js';
import { revokeAffectedUserSessions } from '../authentication/session-revocation.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { AccessPolicyService } from './access-policy.service.js';

// DEMO-B1 (Owner decision 2026-11-18): an administrator with `admin.user.update` types a
// temporary password for a new or locked-out employee and tells it to them. The employee must
// replace it before any session is issued. The password is stored only as an Argon2id hash; it
// is never returned, logged, audited or put in the outbox.
//
// Anti-takeover guard: the actor may only do this for someone whose effective permissions are a
// subset of the actor's own, and never for themselves, so a limited administrator cannot take
// over the owner's or another administrator's account.

const USER_COLUMNS = sql`id, employee_id, username, email, account_status, mfa_enabled, active,
  password_change_required, version_no`;

@Injectable()
export class UserPasswordService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(SERVER_CONFIG) private readonly config: ApiConfig,
    private readonly access: AccessPolicyService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
  ) {}

  async setTemporaryPassword(
    actor: ActorContext,
    key: string,
    userId: string,
    expectedVersion: number,
    temporary: string,
  ): Promise<Record<string, JsonValue>> {
    if (!key || key.length > 128)
      throw AppError.validation('Idempotency-Key', 'REQUIRED', 'Idempotency-Key is required');
    const requestHash = this.idempotency.requestHash({
      userId,
      expectedVersion,
      temporary_digest: hmacHex(temporary, this.config.tokenHmac.key),
    });
    // Hash outside the transaction: Argon2id is deliberately slow.
    const hashed = await this.hashFor(userId, actor.companyId, temporary);
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'admin.user.temporary_password.set',
        key,
        requestHash,
      });
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      const before = (
        await sql<Record<string, JsonValue>>`SELECT ${USER_COLUMNS} FROM users
          WHERE id=${userId} AND company_id=${actor.companyId} AND deleted_at IS NULL FOR UPDATE`.execute(
          trx,
        )
      ).rows[0];
      if (!before) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
      if (Number(before.version_no) !== expectedVersion)
        throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
      if (userId === actor.userId)
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Administrators cannot set a temporary password for themselves',
        );
      if (
        before.active !== true ||
        !['INVITED', 'ACTIVE', 'LOCKED'].includes(before.account_status as string)
      )
        throw new AppError(409, 'STATE_CONFLICT', 'The account is not active');
      await this.assertWithinActorAuthority(trx, actor, userId);
      const response = (
        await sql<Record<string, JsonValue>>`UPDATE users SET password_hash=${hashed.hash},
            password_change_required=true, version_no=version_no+1, updated_at=now(),
            updated_by=${actor.userId}
          WHERE id=${userId} AND company_id=${actor.companyId} AND version_no=${expectedVersion}
          RETURNING ${USER_COLUMNS}`.execute(trx)
      ).rows[0];
      if (!response) throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
      await revokeAffectedUserSessions(trx, this.audit, this.outbox, {
        actor,
        userId,
        reason: 'USER_SECURITY_CHANGED',
      });
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'admin.user.temporary_password_set',
        entityType: 'user',
        entityId: userId,
        requestId: actor.requestId,
        before,
        after: response,
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'user',
        aggregateId: userId,
        eventType: 'admin.user.temporary_password_set',
        requestId: actor.requestId,
        payload: response,
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: response,
        resourceType: 'user',
        resourceId: userId,
      });
      return response;
    });
  }

  private async hashFor(userId: string, companyId: string, temporary: string) {
    const target = (
      await sql<{ username: string }>`SELECT username FROM users
        WHERE id=${userId} AND company_id=${companyId} AND deleted_at IS NULL`.execute(this.db)
    ).rows[0];
    if (!target) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    assertAcceptablePassword('temporary_password', temporary, target.username);
    return {
      hash: await hashPassword(
        temporary,
        this.config.password.pepper,
        this.config.password.pepperId,
      ),
    };
  }

  private async assertWithinActorAuthority(
    trx: Parameters<AccessPolicyService['permissions']>[1],
    actor: ActorContext,
    userId: string,
  ) {
    const mine = new Set(await this.access.permissions(actor, trx));
    const theirs = await this.access.permissions({ companyId: actor.companyId, userId }, trx);
    if (theirs.some((code) => !mine.has(code)))
      throw new AppError(403, 'FORBIDDEN', 'This user holds permissions outside your authority');
  }
}
