import { Inject, Injectable } from '@nestjs/common';
import type { ApiConfig } from '@tbpsr/config';
import type { Database, JsonValue } from '@tbpsr/database';
import { hashPassword, hmacHex, verifyPassword } from '@tbpsr/security';
import { sql } from 'kysely';
import { AppError } from '../../common/contracts.js';
import { DATABASE, SERVER_CONFIG } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { AuthRateLimiter } from './auth-rate-limiter.service.js';
import { assertAcceptablePassword } from './password-policy.js';
import { revokeAffectedUserSessions } from './session-revocation.js';

// DEMO-B1 (Owner decision 2026-11-18): the person who received a temporary password replaces it
// with their own. It is checked exactly like a sign-in (same rate limit, same generic failure)
// so this endpoint cannot be used to discover accounts or to bypass the login throttle.

interface ChangeRow {
  id: string;
  company_id: string;
  username: string;
  password_hash: string | null;
  account_status: string;
  active: boolean;
  password_change_required: boolean;
}

const invalid = () => new AppError(401, 'AUTH_INVALID_CREDENTIALS', 'Invalid credentials');

@Injectable()
export class PasswordChangeService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(SERVER_CONFIG) private readonly config: ApiConfig,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
    private readonly rateLimiter: AuthRateLimiter,
  ) {}

  private peppers() {
    return { [this.config.password.pepperId]: this.config.password.pepper };
  }

  async changeRequired(
    companyId: string,
    requestId: string,
    sourceRiskKey: string,
    key: string,
    input: { username: string; current_password: string; new_password: string },
  ): Promise<Record<string, JsonValue>> {
    if (!key || key.length > 128)
      throw AppError.validation('Idempotency-Key', 'REQUIRED', 'Idempotency-Key is required');
    this.rateLimiter.checkLogin(input.username, sourceRiskKey);
    const row = (
      await sql<ChangeRow>`SELECT id, company_id, username, password_hash, account_status, active,
          password_change_required
        FROM users WHERE company_id=${companyId} AND lower(username)=${input.username.toLowerCase()}
          AND deleted_at IS NULL LIMIT 1`.execute(this.db)
    ).rows[0];
    const fail = async () => {
      this.rateLimiter.recordLoginFailure(input.username, sourceRiskKey);
      await this.db.transaction().execute((trx) =>
        this.audit.append(trx, {
          companyId,
          actorUserId: row?.id ?? null,
          actorType: row ? 'USER' : 'SYSTEM',
          action: 'auth.password.change_failed',
          entityType: 'user',
          entityId: row?.id ?? companyId,
          requestId,
          after: { reason: 'INVALID_CREDENTIALS' },
        }),
      );
      return invalid();
    };
    const requestHash = this.idempotency.requestHash({
      username: input.username.toLowerCase(),
      current_digest: hmacHex(input.current_password, this.config.tokenHmac.key),
      new_digest: hmacHex(input.new_password, this.config.tokenHmac.key),
    });
    if (!row) throw await fail();
    // A retry of a change that already succeeded must replay, even though the temporary password
    // no longer verifies.
    const replay = await this.db.transaction().execute(async (trx) => {
      const claim = await this.idempotency.claim(trx, {
        companyId: row.company_id,
        actorId: row.id,
        scope: 'AUTH-PASSWORD-CHANGE',
        key,
        requestHash,
      });
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      await this.idempotency.abandon(trx, claim.id);
      return null;
    });
    if (replay) return replay;
    const valid = row.password_hash
      ? await verifyPassword(row.password_hash, input.current_password, this.peppers())
      : false;
    if (
      !valid ||
      !row.active ||
      !row.password_change_required ||
      !['ACTIVE', 'INVITED'].includes(row.account_status)
    )
      throw await fail();
    this.rateLimiter.clearLoginFailures(input.username, sourceRiskKey);
    assertAcceptablePassword('new_password', input.new_password, row.username);
    if (input.new_password === input.current_password)
      throw AppError.validation(
        'new_password',
        'SAME_AS_TEMPORARY',
        'Choose a password different from the temporary one',
      );
    const hash = await hashPassword(
      input.new_password,
      this.config.password.pepper,
      this.config.password.pepperId,
    );
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.idempotency.claim(trx, {
        companyId: row.company_id,
        actorId: row.id,
        scope: 'AUTH-PASSWORD-CHANGE',
        key,
        requestHash,
      });
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      // Only the exact temporary hash that was just verified may be replaced.
      const updated = (
        await sql<{ id: string; account_status: string; version_no: number }>`UPDATE users SET
            password_hash=${hash}, password_change_required=false, password_changed_at=now(),
            account_status='ACTIVE', version_no=version_no+1, updated_at=now(), updated_by=${row.id}
          WHERE id=${row.id} AND company_id=${row.company_id} AND password_change_required
            AND password_hash=${row.password_hash} AND active
          RETURNING id, account_status, version_no`.execute(trx)
      ).rows[0];
      if (!updated) throw invalid();
      const actor = {
        companyId: row.company_id,
        userId: row.id,
        requestId,
      };
      await revokeAffectedUserSessions(trx, this.audit, this.outbox, {
        actor,
        userId: row.id,
        reason: 'PASSWORD_CHANGED',
      });
      const response = { password_changed: true, account_status: updated.account_status };
      await this.audit.append(trx, {
        companyId: row.company_id,
        actorUserId: row.id,
        actorType: 'USER',
        action: 'auth.password.changed',
        entityType: 'user',
        entityId: row.id,
        requestId,
        before: { account_status: row.account_status, password_change_required: true },
        after: { account_status: updated.account_status, password_change_required: false },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: row.id,
        responseCode: 200,
        responseJson: response,
        resourceType: 'user',
        resourceId: row.id,
      });
      return response;
    });
  }
}
