import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { ServerConfig } from '@tbpsr/config';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import {
  decryptSecret,
  encryptSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hmacHex,
  matchingTotpCounter,
} from '@tbpsr/security';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE, SERVER_CONFIG } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { AuthRateLimiter } from './auth-rate-limiter.service.js';
import { isInternalAuthError, type InternalAuthError } from './auth.types.js';
import { revokeAffectedUserSessions } from './session-revocation.js';

interface FactorRow {
  id: string;
  company_id: string;
  user_id: string;
  factor_type: 'TOTP';
  status: 'PENDING' | 'ACTIVE' | 'REVOKED';
  label: string | null;
  secret_ciphertext: Buffer;
  enrolled_at: Date;
  verified_at: Date | null;
  version_no: number;
  username: string;
}

@Injectable()
export class MfaService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
    private readonly rateLimiter: AuthRateLimiter,
  ) {}

  async enrollTotp(
    actor: ActorContext,
    idempotencyKey: string,
    label: string | undefined,
  ): Promise<Record<string, JsonValue>> {
    this.rateLimiter.checkSensitive(actor.userId);
    await this.assertRecentAuth(actor);
    const requestHash = this.idempotency.requestHash({ label: label ?? null });
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'AUTH-08',
        key: idempotencyKey,
        requestHash,
      });
      if (claim.replay) {
        const safe = claim.responseJson as Record<string, JsonValue>;
        return this.replayEnrollment(trx, actor, idempotencyKey, safe);
      }
      const existing = await sql<{ id: string }>`
        SELECT id FROM user_mfa_factors
        WHERE company_id=${actor.companyId} AND user_id=${actor.userId}
          AND factor_type='TOTP' AND status IN ('PENDING','ACTIVE')
      `.execute(trx);
      if (existing.rows[0])
        throw new AppError(409, 'STATE_CONFLICT', 'A current TOTP factor already exists');
      const user = await sql<{ username: string }>`
        SELECT username FROM users WHERE id=${actor.userId} AND company_id=${actor.companyId}
      `.execute(trx);
      if (!user.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
      const factorId = randomUUID();
      const challengeId = randomUUID();
      const secret = generateTotpSecret();
      const encrypted = encryptSecret(
        secret,
        this.config.encryption.key,
        this.config.encryption.keyId,
      );
      const challengeToken = this.enrollmentChallengeToken(actor, idempotencyKey);
      const expiresAt = new Date(Date.now() + this.config.auth.challengeTtlSeconds * 1000);
      await sql`
        INSERT INTO user_mfa_factors(
          id, company_id, user_id, factor_type, status, label, secret_ciphertext,
          secret_key_id, enrolled_at, created_by
        ) VALUES (
          ${factorId}, ${actor.companyId}, ${actor.userId}, 'TOTP', 'PENDING', ${label ?? null},
          ${encrypted.ciphertext}, ${encrypted.keyId}, now(), ${actor.userId}
        )
      `.execute(trx);
      await sql`
        INSERT INTO auth_challenges(
          id, company_id, user_id, user_session_id, user_mfa_factor_id, purpose,
          challenge_token_hash, challenge_hash_key_id, max_attempts, expires_at, request_id
        ) VALUES (
          ${challengeId}, ${actor.companyId}, ${actor.userId}, ${actor.sessionId}, ${factorId},
          'MFA_ENROLLMENT', ${hmacHex(challengeToken, this.config.tokenHmac.key)},
          ${this.config.tokenHmac.keyId}, ${this.config.auth.mfaMaxAttempts}, ${expiresAt}, ${actor.requestId}
        )
      `.execute(trx);
      const safe = {
        factor_id: factorId,
        challenge_id: challengeId,
        expires_at: expiresAt.toISOString(),
        username: user.rows[0].username,
        version_no: 1,
      } satisfies Record<string, JsonValue>;
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'auth.mfa.factor_enrolled',
        entityType: 'user_mfa_factor',
        entityId: factorId,
        requestId: actor.requestId,
        after: { status: 'PENDING', factor_type: 'TOTP' },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: safe,
        resourceType: 'user_mfa_factor',
        resourceId: factorId,
      });
      return this.enrollmentResponse(safe, secret, challengeToken);
    });
  }

  async confirmTotp(
    actor: ActorContext,
    idempotencyKey: string,
    input: {
      factor_id: string;
      challenge_id: string;
      challenge_token: string;
      code: string;
      expected_version: number;
    },
  ): Promise<Record<string, JsonValue>> {
    this.rateLimiter.checkMfa(actor.userId);
    const requestHash = this.idempotency.requestHash({
      factor_id: input.factor_id,
      challenge_id: input.challenge_id,
      challenge_fingerprint: hmacHex(input.challenge_token, this.config.tokenHmac.key),
      code_fingerprint: hmacHex(input.code, this.config.tokenHmac.key),
      expected_version: input.expected_version,
    });
    const result: Record<string, JsonValue> | InternalAuthError = await this.db
      .transaction()
      .execute(async (trx) => {
        const selected = await sql<
          FactorRow & {
            challenge_status: string;
            challenge_expires_at: Date;
            attempt_count: number;
            max_attempts: number;
          }
        >`
        SELECT f.id, f.company_id, f.user_id, f.factor_type, f.status, f.label,
               f.secret_ciphertext, f.enrolled_at, f.verified_at, f.version_no, u.username,
               ch.status AS challenge_status, ch.expires_at AS challenge_expires_at,
               ch.attempt_count, ch.max_attempts
        FROM user_mfa_factors f
        JOIN users u ON u.id=f.user_id AND u.company_id=f.company_id
        JOIN auth_challenges ch ON ch.id=${input.challenge_id} AND ch.user_mfa_factor_id=f.id
          AND ch.user_session_id=${actor.sessionId} AND ch.company_id=f.company_id
        WHERE f.id=${input.factor_id} AND f.company_id=${actor.companyId} AND f.user_id=${actor.userId}
          AND ch.challenge_hash_key_id=${this.config.tokenHmac.keyId}
          AND ch.challenge_token_hash=${hmacHex(input.challenge_token, this.config.tokenHmac.key)}
        FOR UPDATE OF f, ch
      `.execute(trx);
        const row = selected.rows[0];
        if (!row) throw new AppError(401, 'AUTH_MFA_INVALID', 'MFA verification failed');
        const claim = await this.idempotency.claim(trx, {
          companyId: actor.companyId,
          actorId: actor.userId,
          scope: 'AUTH-09',
          key: idempotencyKey,
          requestHash,
        });
        if (claim.replay) {
          return {
            factor_id: input.factor_id,
            status: 'ACTIVE',
            recovery_codes: [],
            already_issued: true,
          };
        }
        if (row.version_no !== input.expected_version)
          throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
        if (
          row.status !== 'PENDING' ||
          row.challenge_status !== 'PENDING' ||
          row.challenge_expires_at <= new Date()
        ) {
          if (row.challenge_status === 'PENDING') {
            await sql`UPDATE auth_challenges SET status='EXPIRED', version_no=version_no+1, updated_at=now() WHERE id=${input.challenge_id}`.execute(
              trx,
            );
          }
          await this.idempotency.abandon(trx, claim.id);
          return {
            error: true,
            status: 401,
            code: 'AUTH_CHALLENGE_EXPIRED',
            message: 'MFA challenge expired',
          };
        }
        const secret = decryptSecret(row.secret_ciphertext, this.config.encryption.key);
        const totpCounter = matchingTotpCounter(secret, input.code);
        if (totpCounter === null) {
          await this.failedChallengeAttempt(
            trx,
            input.challenge_id,
            row.attempt_count,
            row.max_attempts,
          );
          await this.audit.append(trx, {
            companyId: actor.companyId,
            actorUserId: actor.userId,
            actorType: 'USER',
            action: 'auth.mfa.failed',
            entityType: 'auth_challenge',
            entityId: input.challenge_id,
            requestId: actor.requestId,
            after: { attempt_count: row.attempt_count + 1 },
          });
          await this.idempotency.abandon(trx, claim.id);
          return {
            error: true,
            status: 401,
            code: 'AUTH_MFA_INVALID',
            message: 'MFA verification failed',
          };
        }
        const recoveryCodes = generateRecoveryCodes(10);
        for (const code of recoveryCodes) {
          await sql`
          INSERT INTO user_mfa_recovery_codes(
            id, company_id, user_id, user_mfa_factor_id, code_hash, code_hash_key_id
          ) VALUES (
            ${randomUUID()}, ${actor.companyId}, ${actor.userId}, ${row.id},
            ${hmacHex(code, this.config.tokenHmac.key)}, ${this.config.tokenHmac.keyId}
          )
        `.execute(trx);
        }
        await sql`
        UPDATE user_mfa_factors SET status='ACTIVE', verified_at=now(),
          last_used_at=${new Date(totpCounter * 30_000)}, version_no=version_no+1,
          updated_at=now(), updated_by=${actor.userId} WHERE id=${row.id}
      `.execute(trx);
        await sql`
        UPDATE auth_challenges SET status='CONSUMED', verified_at=now(), consumed_at=now(),
          version_no=version_no+1, updated_at=now() WHERE id=${input.challenge_id}
      `.execute(trx);
        await sql`
        UPDATE users SET mfa_enabled=true, version_no=version_no+1, updated_at=now(), updated_by=${actor.userId}
          WHERE id=${actor.userId} AND company_id=${actor.companyId}
      `.execute(trx);
        const response = { factor_id: row.id, status: 'ACTIVE', version_no: row.version_no + 1 };
        await this.writeFactorChange(
          trx,
          actor,
          'auth.mfa.verified',
          row.id,
          { status: row.status },
          response,
        );
        await revokeAffectedUserSessions(trx, this.audit, this.outbox, {
          actor,
          userId: actor.userId,
          reason: 'MFA_FACTOR_ACTIVATED',
        });
        await this.idempotency.complete(trx, {
          id: claim.id,
          actorId: actor.userId,
          responseCode: 200,
          responseJson: response,
          resourceType: 'user_mfa_factor',
          resourceId: row.id,
        });
        return { ...response, recovery_codes: recoveryCodes };
      });
    if (isInternalAuthError(result)) throw new AppError(result.status, result.code, result.message);
    return result;
  }

  async rotateRecoveryCodes(
    actor: ActorContext,
    idempotencyKey: string,
    expectedVersion: number,
  ): Promise<Record<string, JsonValue>> {
    this.rateLimiter.checkSensitive(actor.userId);
    await this.assertRecentAuth(actor);
    const requestHash = this.idempotency.requestHash({ expectedVersion });
    return this.db.transaction().execute(async (trx) => {
      const factor = await this.currentActiveFactor(trx, actor);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'AUTH-10',
        key: idempotencyKey,
        requestHash,
      });
      if (claim.replay) {
        return {
          factor_id: factor.id,
          recovery_codes: [],
          already_issued: true,
          version_no: factor.version_no,
        };
      }
      if (factor.version_no !== expectedVersion)
        throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
      await sql`
        UPDATE user_mfa_recovery_codes SET revoked_at=COALESCE(revoked_at, now()),
          version_no=version_no+CASE WHEN revoked_at IS NULL THEN 1 ELSE 0 END,
          updated_at=now(), updated_by=${actor.userId}
        WHERE company_id=${actor.companyId} AND user_id=${actor.userId} AND consumed_at IS NULL;
      `.execute(trx);
      const recoveryCodes = generateRecoveryCodes(10);
      for (const code of recoveryCodes) {
        await sql`
          INSERT INTO user_mfa_recovery_codes(
            id, company_id, user_id, user_mfa_factor_id, code_hash, code_hash_key_id
          ) VALUES (
            ${randomUUID()}, ${actor.companyId}, ${actor.userId}, ${factor.id},
            ${hmacHex(code, this.config.tokenHmac.key)}, ${this.config.tokenHmac.keyId}
          )
        `.execute(trx);
      }
      await sql`UPDATE user_mfa_factors SET version_no=version_no+1, updated_at=now(), updated_by=${actor.userId} WHERE id=${factor.id}`.execute(
        trx,
      );
      const response = { factor_id: factor.id, version_no: factor.version_no + 1 };
      await this.writeFactorChange(
        trx,
        actor,
        'auth.mfa.recovery_codes_rotated',
        factor.id,
        null,
        response,
      );
      await revokeAffectedUserSessions(trx, this.audit, this.outbox, {
        actor,
        userId: actor.userId,
        reason: 'MFA_RECOVERY_CODES_ROTATED',
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: response,
        resourceType: 'user_mfa_factor',
        resourceId: factor.id,
      });
      return { ...response, recovery_codes: recoveryCodes };
    });
  }

  async deactivate(
    actor: ActorContext,
    idempotencyKey: string,
    factorId: string,
    expectedVersion: number,
  ): Promise<Record<string, JsonValue>> {
    this.rateLimiter.checkSensitive(actor.userId);
    await this.assertRecentAuth(actor);
    const requestHash = this.idempotency.requestHash({ factorId, expectedVersion });
    return this.db.transaction().execute(async (trx) => {
      const required = await sql<{ value_json: { required?: boolean } }>`
        SELECT value_json FROM company_settings
        WHERE company_id=${actor.companyId} AND setting_key='security.mfa.required'
          AND active=true AND deleted_at IS NULL AND effective_from<=now()
          AND (effective_to IS NULL OR effective_to>now())
        ORDER BY effective_from DESC LIMIT 1
      `.execute(trx);
      if (required.rows[0]?.value_json.required) {
        throw new AppError(
          422,
          'BUSINESS_RULE_VIOLATION',
          'Company policy requires MFA',
          false,
          [],
          'SECURITY_MFA_REQUIRED',
        );
      }
      const selected = await sql<FactorRow>`
        SELECT f.id, f.company_id, f.user_id, f.factor_type, f.status, f.label,
               f.secret_ciphertext, f.enrolled_at, f.verified_at, f.version_no, u.username
        FROM user_mfa_factors f JOIN users u ON u.id=f.user_id AND u.company_id=f.company_id
        WHERE f.id=${factorId} AND f.company_id=${actor.companyId} AND f.user_id=${actor.userId}
        FOR UPDATE OF f
      `.execute(trx);
      const row = selected.rows[0];
      if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'AUTH-11',
        key: idempotencyKey,
        requestHash,
      });
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      if (row.version_no !== expectedVersion)
        throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
      if (row.status !== 'REVOKED') {
        await sql`
          UPDATE user_mfa_factors SET status='REVOKED', revoked_at=now(), revoked_by=${actor.userId},
            revocation_reason='USER_DEACTIVATED', version_no=version_no+1,
            updated_at=now(), updated_by=${actor.userId} WHERE id=${row.id}
        `.execute(trx);
        await sql`
          UPDATE user_mfa_recovery_codes SET revoked_at=COALESCE(revoked_at, now()),
            version_no=version_no+CASE WHEN revoked_at IS NULL THEN 1 ELSE 0 END,
            updated_at=now(), updated_by=${actor.userId} WHERE user_mfa_factor_id=${row.id}
        `.execute(trx);
        await sql`
          UPDATE users SET mfa_enabled=false, version_no=version_no+1, updated_at=now(),
            updated_by=${actor.userId} WHERE id=${actor.userId} AND company_id=${actor.companyId}
        `.execute(trx);
      }
      const response = {
        factor_id: row.id,
        status: 'REVOKED',
        version_no: row.status === 'REVOKED' ? row.version_no : row.version_no + 1,
      };
      await this.writeFactorChange(
        trx,
        actor,
        'auth.mfa.factor_revoked',
        row.id,
        { status: row.status },
        response,
      );
      if (row.status !== 'REVOKED') {
        await revokeAffectedUserSessions(trx, this.audit, this.outbox, {
          actor,
          userId: actor.userId,
          reason: 'MFA_FACTOR_DEACTIVATED',
        });
      }
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: response,
        resourceType: 'user_mfa_factor',
        resourceId: row.id,
      });
      return response;
    });
  }

  private async assertRecentAuth(actor: ActorContext): Promise<void> {
    const selected = await sql<{ auth_time: Date; mfa_verified_at: Date | null }>`
      SELECT auth_time, mfa_verified_at FROM user_sessions
      WHERE id=${actor.sessionId} AND company_id=${actor.companyId} AND user_id=${actor.userId} AND status='ACTIVE'
    `.execute(this.db);
    const row = selected.rows[0];
    const latest = Math.max(row?.auth_time.getTime() ?? 0, row?.mfa_verified_at?.getTime() ?? 0);
    if (Date.now() - latest > this.config.auth.recentAuthSeconds * 1_000) {
      throw new AppError(401, 'AUTH_REAUTH_REQUIRED', 'Recent authentication is required');
    }
  }

  private async currentActiveFactor(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
  ): Promise<FactorRow> {
    const selected = await sql<FactorRow>`
      SELECT f.id, f.company_id, f.user_id, f.factor_type, f.status, f.label,
             f.secret_ciphertext, f.enrolled_at, f.verified_at, f.version_no, u.username
      FROM user_mfa_factors f JOIN users u ON u.id=f.user_id AND u.company_id=f.company_id
      WHERE f.company_id=${actor.companyId} AND f.user_id=${actor.userId} AND f.status='ACTIVE'
      FOR UPDATE OF f
    `.execute(trx);
    const factor = selected.rows[0];
    if (!factor) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return factor;
  }

  private enrollmentChallengeToken(actor: ActorContext, idempotencyKey: string): string {
    return Buffer.from(
      hmacHex(
        `mfa-enrollment:${actor.companyId}:${actor.userId}:${idempotencyKey}`,
        this.config.tokenHmac.key,
      ),
      'hex',
    ).toString('base64url');
  }

  private async replayEnrollment(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    idempotencyKey: string,
    safe: Record<string, JsonValue>,
  ): Promise<Record<string, JsonValue>> {
    if (typeof safe.factor_id !== 'string')
      throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Enrollment result unavailable');
    if (typeof safe.challenge_id !== 'string')
      throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Enrollment result unavailable');
    const selected = await sql<{
      secret_ciphertext: Buffer;
      status: string;
      challenge_status: string;
      expires_at: Date;
    }>`
      SELECT f.secret_ciphertext,f.status,ch.status AS challenge_status,ch.expires_at
      FROM user_mfa_factors f
      JOIN auth_challenges ch ON ch.id=${safe.challenge_id}
        AND ch.user_mfa_factor_id=f.id AND ch.company_id=f.company_id
      WHERE f.id=${safe.factor_id} AND f.company_id=${actor.companyId} AND f.user_id=${actor.userId}
      FOR UPDATE OF f,ch
    `.execute(trx);
    const row = selected.rows[0];
    if (
      !row ||
      row.status !== 'PENDING' ||
      row.challenge_status !== 'PENDING' ||
      row.expires_at <= new Date()
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Enrollment is no longer pending');
    return this.enrollmentResponse(
      safe,
      decryptSecret(row.secret_ciphertext, this.config.encryption.key),
      this.enrollmentChallengeToken(actor, idempotencyKey),
    );
  }

  private enrollmentResponse(
    safe: Record<string, JsonValue>,
    secret: string,
    challengeToken: string,
  ): Record<string, JsonValue> {
    if (typeof safe.username !== 'string')
      throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Enrollment result unavailable');
    const username = safe.username;
    const label = encodeURIComponent(`TB Putra SR:${username}`);
    return {
      ...safe,
      secret,
      provisioning_uri: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent('TB Putra SR')}`,
      challenge_token: challengeToken,
    };
  }

  private async failedChallengeAttempt(
    trx: Transaction<DatabaseSchema>,
    challengeId: string,
    attempts: number,
    maxAttempts: number,
  ): Promise<void> {
    const next = attempts + 1;
    await sql`
      UPDATE auth_challenges SET attempt_count=${next},
        status=CASE WHEN ${next} >= ${maxAttempts} THEN 'CANCELLED' ELSE status END,
        version_no=version_no+1, updated_at=now() WHERE id=${challengeId}
    `.execute(trx);
  }

  private async writeFactorChange(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    action: string,
    factorId: string,
    before: unknown,
    after: unknown,
  ): Promise<void> {
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action,
      entityType: 'user_mfa_factor',
      entityId: factorId,
      requestId: actor.requestId,
      before,
      after,
    });
    await this.outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: 'user_mfa_factor',
      aggregateId: factorId,
      eventType: `security.${action}`,
      requestId: actor.requestId,
    });
  }
}
