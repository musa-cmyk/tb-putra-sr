import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { ApiConfig } from '@tbpsr/config';
import type { Database, JsonValue } from '@tbpsr/database';
import { hashPassword, hmacHex } from '@tbpsr/security';
import { sql } from 'kysely';
import { AppError } from '../../common/contracts.js';
import { DATABASE, SERVER_CONFIG } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { AuthRateLimiter } from './auth-rate-limiter.service.js';
import { assertAcceptablePassword } from './password-policy.js';
import { PASSWORD_RESET_MAILER, type PasswordResetMailer } from './password-reset-mailer.js';
import { revokeAffectedUserSessions } from './session-revocation.js';

// PWD-02 (Owner decision 2026-11-18): "forgot password" with a 6-digit code sent to the email on
// the user's account (Gmail of the store). Rules:
// - the request always answers the same way, whether or not the account exists (no enumeration);
// - only an HMAC of the code is stored, bound to the user; one live code per user;
// - wrong codes are counted in the database and lock the code at the limit;
// - a successful reset activates the account, clears any temporary-password flag and signs out
//   every session.

interface ResetUser {
  id: string;
  company_id: string;
  username: string;
  email: string | null;
  account_status: string;
}

const invalid = () => new AppError(401, 'AUTH_RESET_INVALID', 'The code is invalid or has expired');

@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(SERVER_CONFIG) private readonly config: ApiConfig,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
    private readonly rateLimiter: AuthRateLimiter,
    @Optional() @Inject(PASSWORD_RESET_MAILER) private readonly mailer: PasswordResetMailer | null,
  ) {}

  private digest(userId: string, code: string): string {
    return hmacHex(`password-reset:${userId}:${code}`, this.config.tokenHmac.key);
  }

  private async findUser(companyId: string, identifier: string): Promise<ResetUser | undefined> {
    const lowered = identifier.trim().toLowerCase();
    return (
      await sql<ResetUser>`SELECT id, company_id, username, email, account_status FROM users
        WHERE company_id=${companyId} AND deleted_at IS NULL AND active
          AND account_status IN ('ACTIVE','INVITED')
          AND (lower(username)=${lowered} OR lower(email)=${lowered})
        ORDER BY (lower(username)=${lowered}) DESC LIMIT 1`.execute(this.db)
    ).rows[0];
  }

  /** Always resolves to the same answer for any identifier; sends a code only when it can. */
  async request(
    companyId: string,
    requestId: string,
    sourceRiskKey: string,
    key: string,
    identifier: string,
  ): Promise<Record<string, JsonValue>> {
    if (!this.mailer)
      throw new AppError(
        503,
        'DEPENDENCY_UNAVAILABLE',
        'Password reset by email is not configured',
        false,
      );
    if (!key || key.length > 128)
      throw AppError.validation('Idempotency-Key', 'REQUIRED', 'Idempotency-Key is required');
    const answer = {
      accepted: true,
      expires_in_seconds: this.config.passwordReset.codeTtlSeconds,
    };
    const requestHash = this.idempotency.requestHash({
      identifier: identifier.trim().toLowerCase(),
    });
    const user = await this.findUser(companyId, identifier);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const id = randomUUID();
    const expiresAt = new Date(Date.now() + this.config.passwordReset.codeTtlSeconds * 1000);
    const issued = await this.db.transaction().execute(async (trx) => {
      const claim = await this.idempotency.claim(trx, {
        companyId,
        actorId: user?.id ?? null,
        scope: 'AUTH-PASSWORD-FORGOT',
        key,
        requestHash,
        retentionDays: 1,
      });
      // A retry with the same key never sends a second email.
      if (claim.replay) return false;
      this.rateLimiter.checkSensitive(
        `reset-request:${identifier.trim().toLowerCase()}:${sourceRiskKey}`,
      );
      if (user?.email) {
        await sql`UPDATE password_reset_requests SET status='SUPERSEDED', updated_at=now()
          WHERE company_id=${companyId} AND user_id=${user.id} AND status='PENDING'`.execute(trx);
        await sql`INSERT INTO password_reset_requests(id, company_id, user_id, code_hash,
            code_hash_key_id, max_attempts, expires_at, request_id)
          VALUES (${id}, ${companyId}, ${user.id}, ${this.digest(user.id, code)},
            ${this.config.tokenHmac.keyId}, ${this.config.passwordReset.maxAttempts}, ${expiresAt},
            ${requestId})`.execute(trx);
      }
      await this.audit.append(trx, {
        companyId,
        actorUserId: user?.id ?? null,
        actorType: user ? 'USER' : 'SYSTEM',
        action: 'auth.password_reset.requested',
        entityType: user ? 'user' : 'company',
        entityId: user?.id ?? companyId,
        requestId,
        after: user?.email
          ? { outcome: 'CODE_ISSUED', reset_request_id: id, expires_at: expiresAt.toISOString() }
          : { outcome: user ? 'NO_EMAIL' : 'NO_MATCH' },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: user?.id ?? null,
        responseCode: 202,
        responseJson: answer,
      });
      return Boolean(user?.email);
    });
    // Delivery happens after the answer so the response time does not reveal the account.
    if (issued && user) void this.deliver(companyId, requestId, id, user, code);
    return answer;
  }

  private async deliver(
    companyId: string,
    requestId: string,
    resetId: string,
    user: ResetUser,
    code: string,
  ): Promise<void> {
    try {
      await this.mailer!.send({
        to: user.email!,
        username: user.username,
        code,
        minutes: Math.round(this.config.passwordReset.codeTtlSeconds / 60),
      });
      await sql`UPDATE password_reset_requests SET delivered_at=now(), updated_at=now()
        WHERE id=${resetId}`.execute(this.db);
    } catch (error) {
      this.logger.warn(
        `Password reset email failed for request ${requestId}: ${error instanceof Error ? error.name : 'unknown'}`,
      );
      await this.db
        .transaction()
        .execute((trx) =>
          this.audit.append(trx, {
            companyId,
            actorUserId: user.id,
            actorType: 'SYSTEM',
            action: 'auth.password_reset.delivery_failed',
            entityType: 'user',
            entityId: user.id,
            requestId,
            after: { reset_request_id: resetId },
          }),
        )
        .catch(() => undefined);
    }
  }

  async reset(
    companyId: string,
    requestId: string,
    sourceRiskKey: string,
    key: string,
    input: { identifier: string; code: string; new_password: string },
  ): Promise<Record<string, JsonValue>> {
    if (!key || key.length > 128)
      throw AppError.validation('Idempotency-Key', 'REQUIRED', 'Idempotency-Key is required');
    this.rateLimiter.checkLogin(input.identifier, sourceRiskKey);
    const fail = () => {
      this.rateLimiter.recordLoginFailure(input.identifier, sourceRiskKey);
      return invalid();
    };
    const user = await this.findUser(companyId, input.identifier);
    if (!user || !/^\d{6}$/.test(input.code)) throw fail();
    const requestHash = this.idempotency.requestHash({
      identifier: input.identifier.trim().toLowerCase(),
      code_digest: this.digest(user.id, input.code),
      new_digest: hmacHex(input.new_password, this.config.tokenHmac.key),
    });
    const scope = 'AUTH-PASSWORD-RESET';
    // Step 1: replay, or check the code and count a wrong attempt durably.
    const checked = await this.db.transaction().execute(async (trx) => {
      const claim = await this.idempotency.claim(trx, {
        companyId,
        actorId: user.id,
        scope,
        key,
        requestHash,
      });
      if (claim.replay) return { replay: claim.responseJson as Record<string, JsonValue> };
      await this.idempotency.abandon(trx, claim.id);
      const pending = (
        await sql<{
          id: string;
          code_hash: string;
          attempt_count: number;
          max_attempts: number;
          expired: boolean;
        }>`SELECT id, code_hash, attempt_count, max_attempts, expires_at <= now() AS expired
          FROM password_reset_requests
          WHERE company_id=${companyId} AND user_id=${user.id} AND status='PENDING'
          FOR UPDATE`.execute(trx)
      ).rows[0];
      if (!pending) return { ok: false as const };
      if (pending.expired) {
        await sql`UPDATE password_reset_requests SET status='EXPIRED', updated_at=now()
          WHERE id=${pending.id}`.execute(trx);
        return { ok: false as const };
      }
      const expected = Buffer.from(pending.code_hash, 'hex');
      const actual = Buffer.from(this.digest(user.id, input.code), 'hex');
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
        const attempts = Number(pending.attempt_count) + 1;
        await sql`UPDATE password_reset_requests SET attempt_count=${attempts},
            status=CASE WHEN ${attempts} >= max_attempts THEN 'LOCKED' ELSE status END,
            updated_at=now()
          WHERE id=${pending.id}`.execute(trx);
        await this.audit.append(trx, {
          companyId,
          actorUserId: user.id,
          actorType: 'USER',
          action: 'auth.password_reset.code_rejected',
          entityType: 'user',
          entityId: user.id,
          requestId,
          after: { reset_request_id: pending.id, attempt_count: attempts },
        });
        return { ok: false as const };
      }
      return { ok: true as const, resetId: pending.id };
    });
    if ('replay' in checked) return checked.replay;
    if (!checked.ok) throw fail();
    // Step 2: the code is right; the new password must meet the rules (code stays usable if not).
    assertAcceptablePassword('new_password', input.new_password, user.username);
    const hash = await hashPassword(
      input.new_password,
      this.config.password.pepper,
      this.config.password.pepperId,
    );
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.idempotency.claim(trx, {
        companyId,
        actorId: user.id,
        scope,
        key,
        requestHash,
      });
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      const used = (
        await sql<{ id: string }>`UPDATE password_reset_requests SET status='USED', used_at=now(),
            updated_at=now()
          WHERE id=${checked.resetId} AND status='PENDING' AND expires_at > now()
          RETURNING id`.execute(trx)
      ).rows[0];
      if (!used) throw invalid();
      const updated = (
        await sql<{ account_status: string }>`UPDATE users SET password_hash=${hash},
            password_change_required=false, password_changed_at=now(), account_status='ACTIVE',
            version_no=version_no+1, updated_at=now(), updated_by=${user.id}
          WHERE id=${user.id} AND company_id=${companyId} AND active
            AND account_status IN ('ACTIVE','INVITED')
          RETURNING account_status`.execute(trx)
      ).rows[0];
      if (!updated) throw invalid();
      await revokeAffectedUserSessions(trx, this.audit, this.outbox, {
        actor: { companyId, userId: user.id, requestId },
        userId: user.id,
        reason: 'PASSWORD_RESET',
      });
      await this.audit.append(trx, {
        companyId,
        actorUserId: user.id,
        actorType: 'USER',
        action: 'auth.password_reset.completed',
        entityType: 'user',
        entityId: user.id,
        requestId,
        before: { account_status: user.account_status },
        after: { account_status: updated.account_status, reset_request_id: checked.resetId },
      });
      const response = { password_changed: true };
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: user.id,
        responseCode: 200,
        responseJson: response,
        resourceType: 'user',
        resourceId: user.id,
      });
      this.rateLimiter.clearLoginFailures(input.identifier, sourceRiskKey);
      return response;
    });
  }
}
