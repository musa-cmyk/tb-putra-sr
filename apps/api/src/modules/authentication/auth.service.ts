import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { ApiConfig } from '@tbpsr/config';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import {
  decryptSecret,
  encryptSecret,
  hmacHex,
  matchingTotpCounter,
  randomOpaqueToken,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
  type AccessClaims,
} from '@tbpsr/security';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE, SERVER_CONFIG } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { AuthRateLimiter } from './auth-rate-limiter.service.js';
import type {
  AccessTokenData,
  AuthFlowResult,
  InternalAuthError,
  MfaChallengeData,
} from './auth.types.js';
import { isInternalAuthError } from './auth.types.js';

interface LoginUserRow {
  id: string;
  company_id: string;
  username: string;
  password_hash: string | null;
  account_status: string;
  active: boolean;
  mfa_enabled: boolean;
  password_change_required: boolean;
}

interface SessionIssue {
  data: AccessTokenData;
  refreshToken: string;
  csrfToken: string;
}

interface SessionRow {
  id: string;
  company_id: string;
  user_id: string;
  status: string;
  security_epoch: number;
  csrf_token_hash: string;
  idle_expires_at: Date;
  absolute_expires_at: Date;
  mfa_level: 'NONE' | 'TOTP' | 'RECOVERY';
  mfa_verified_at: Date | null;
  version_no: number;
  account_status: string;
  user_active: boolean;
}

interface RefreshRow extends SessionRow {
  token_id: string;
  refresh_token_family_id: string;
  sequence_no: string;
  consumed_at: Date | null;
  token_revoked_at: Date | null;
  rotation_idempotency_key: string | null;
  rotation_request_hash: string | null;
  replaced_by_refresh_token_id: string | null;
  retry_token_ciphertext: Buffer | null;
  retry_encryption_key_id: string | null;
  retry_recoverable_until: Date | null;
  token_expires_at: Date;
  family_status: string;
  family_absolute_expires_at: Date;
}

function authError(status: number, code: string, message: string): InternalAuthError {
  return { error: true, status, code, message };
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(SERVER_CONFIG) private readonly config: ApiConfig,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
    private readonly rateLimiter: AuthRateLimiter,
  ) {}

  async login(
    companyId: string,
    requestId: string,
    sourceRiskKey: string,
    idempotencyKey: string,
    input: {
      username: string;
      password: string;
      client_type: 'OPERATIONS_WEB' | 'POS_WEB' | 'DRIVER_WEB';
      client_name?: string;
    },
  ): Promise<AuthFlowResult> {
    this.rateLimiter.checkLogin(input.username, sourceRiskKey);
    const selected = await sql<LoginUserRow>`
      SELECT id, company_id, username, password_hash, account_status, active, mfa_enabled,
             password_change_required
      FROM users
      WHERE company_id = ${companyId} AND lower(username) = ${input.username.toLowerCase()}
      LIMIT 1
    `.execute(this.db);
    const user = selected.rows[0];
    const validPassword = user?.password_hash
      ? await verifyPassword(user.password_hash, input.password, {
          [this.config.password.pepperId]: this.config.password.pepper,
        })
      : false;
    // DEMO-B1: a temporary password is correct but never yields a session; the person must
    // choose their own password first (POST /auth/password/change-required).
    if (
      user &&
      validPassword &&
      user.active &&
      user.password_change_required &&
      (user.account_status === 'ACTIVE' || user.account_status === 'INVITED')
    ) {
      this.rateLimiter.clearLoginFailures(input.username, sourceRiskKey);
      throw new AppError(
        403,
        'PASSWORD_CHANGE_REQUIRED',
        'Choose a new password before signing in',
      );
    }
    if (!user || !validPassword || !user.active || user.account_status !== 'ACTIVE') {
      this.rateLimiter.recordLoginFailure(input.username, sourceRiskKey);
      await this.auditLoginFailure(companyId, user?.id ?? randomUUID(), requestId);
      throw new AppError(401, 'AUTH_INVALID_CREDENTIALS', 'Invalid credentials');
    }
    this.rateLimiter.clearLoginFailures(input.username, sourceRiskKey);

    const passwordFingerprint = hmacHex(input.password, this.config.tokenHmac.key);
    const requestHash = this.idempotency.requestHash({
      username: input.username.toLowerCase(),
      password_fingerprint: passwordFingerprint,
      client_type: input.client_type,
      client_name: input.client_name ?? null,
    });
    const result = await this.db.transaction().execute(async (trx) => {
      const claim = await this.idempotency.claim(trx, {
        companyId: user.company_id,
        actorId: user.id,
        scope: 'AUTH-01',
        key: idempotencyKey,
        requestHash,
      });
      if (claim.replay) return this.replayLogin(trx, user, claim.responseJson, idempotencyKey);

      if (user.mfa_enabled) {
        const factor = await sql<{ id: string }>`
          SELECT id FROM user_mfa_factors
          WHERE company_id = ${user.company_id} AND user_id = ${user.id}
            AND factor_type = 'TOTP' AND status = 'ACTIVE'
          LIMIT 1
        `.execute(trx);
        if (!factor.rows[0])
          throw new AppError(409, 'STATE_CONFLICT', 'MFA account state requires support');
        const challengeId = randomUUID();
        const challengeToken = this.deterministicChallengeToken(
          user.company_id,
          idempotencyKey,
          user.id,
          'LOGIN_MFA',
        );
        const expiresAt = new Date(Date.now() + this.config.auth.challengeTtlSeconds * 1000);
        await sql`
          INSERT INTO auth_challenges(
            id, company_id, user_id, user_mfa_factor_id, purpose, challenge_token_hash,
            challenge_hash_key_id, max_attempts, expires_at, request_id
          ) VALUES (
            ${challengeId}, ${user.company_id}, ${user.id}, ${factor.rows[0].id}, 'LOGIN_MFA',
            ${hmacHex(challengeToken, this.config.tokenHmac.key)}, ${this.config.tokenHmac.keyId},
            ${this.config.auth.mfaMaxAttempts}, ${expiresAt}, ${requestId}
          )
        `.execute(trx);
        const safe = {
          kind: 'MFA_CHALLENGE',
          challenge_id: challengeId,
          expires_at: expiresAt.toISOString(),
          allowed_methods: ['TOTP', 'RECOVERY'],
          client_type: input.client_type,
          client_name: input.client_name ?? null,
        } satisfies Record<string, JsonValue>;
        await this.audit.append(trx, {
          companyId: user.company_id,
          actorUserId: user.id,
          actorType: 'USER',
          action: 'auth.mfa.challenge_created',
          entityType: 'auth_challenge',
          entityId: challengeId,
          requestId,
          after: { purpose: 'LOGIN_MFA', expires_at: safe.expires_at },
        });
        await this.idempotency.complete(trx, {
          id: claim.id,
          actorId: user.id,
          responseCode: 202,
          responseJson: safe,
          resourceType: 'auth_challenge',
          resourceId: challengeId,
        });
        return {
          status: 202,
          data: {
            challenge_id: challengeId,
            challenge_token: challengeToken,
            allowed_methods: ['TOTP', 'RECOVERY'],
            expires_at: expiresAt.toISOString(),
          } satisfies MfaChallengeData,
        } satisfies AuthFlowResult;
      }

      const issue = await this.issueSession(trx, user, input, 'NONE', null);
      const safe = this.safeIssue(issue.data);
      await this.audit.append(trx, {
        companyId: user.company_id,
        actorUserId: user.id,
        actorType: 'USER',
        action: 'auth.login.succeeded',
        entityType: 'user_session',
        entityId: issue.data.session_id,
        requestId,
        after: { client_type: input.client_type, mfa_level: 'NONE' },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: user.id,
        responseCode: 200,
        responseJson: safe,
        resourceType: 'user_session',
        resourceId: issue.data.session_id,
      });
      return {
        status: 200,
        data: issue.data,
        refreshToken: issue.refreshToken,
        csrfToken: issue.csrfToken,
      } satisfies AuthFlowResult;
    });
    if (result.status === 200) {
      await sql`UPDATE users SET last_login_at=now(),updated_at=now() WHERE id=${user.id} AND company_id=${user.company_id}`.execute(
        this.db,
      );
    }
    return result;
  }

  async verifyMfa(
    companyId: string,
    requestId: string,
    idempotencyKey: string,
    input: {
      challenge_id: string;
      challenge_token: string;
      method: 'TOTP' | 'RECOVERY';
      code: string;
    },
  ): Promise<AuthFlowResult> {
    const challengeFingerprint = hmacHex(input.challenge_token, this.config.tokenHmac.key);
    const codeFingerprint = hmacHex(input.code, this.config.tokenHmac.key);
    const requestHash = this.idempotency.requestHash({
      challenge_id: input.challenge_id,
      challenge_fingerprint: challengeFingerprint,
      method: input.method,
      code_fingerprint: codeFingerprint,
    });
    const result = await this.db.transaction().execute(async (trx) => {
      const selected = await sql<{
        id: string;
        user_id: string;
        user_mfa_factor_id: string | null;
        status: string;
        attempt_count: number;
        max_attempts: number;
        expires_at: Date;
        purpose: string;
        secret_ciphertext: Buffer | null;
        factor_status: string;
        factor_last_used_at: Date | null;
        account_status: string;
        active: boolean;
        username: string;
        password_hash: string | null;
        password_change_required: boolean;
        mfa_enabled: boolean;
      }>`
        SELECT ch.id, ch.user_id, ch.user_mfa_factor_id, ch.status, ch.attempt_count,
               ch.max_attempts, ch.expires_at, ch.purpose, f.secret_ciphertext,
               f.status AS factor_status, f.last_used_at AS factor_last_used_at,
               u.account_status, u.active, u.username, u.password_hash, u.mfa_enabled,
               u.password_change_required
        FROM auth_challenges ch
        JOIN users u ON u.id = ch.user_id AND u.company_id = ch.company_id
        JOIN user_mfa_factors f ON f.id = ch.user_mfa_factor_id AND f.company_id = ch.company_id
        WHERE ch.id = ${input.challenge_id} AND ch.company_id = ${companyId}
          AND ch.challenge_hash_key_id = ${this.config.tokenHmac.keyId}
          AND ch.challenge_token_hash = ${challengeFingerprint}
        FOR UPDATE OF ch, u, f
      `.execute(trx);
      const challenge = selected.rows[0];
      if (!challenge || challenge.purpose !== 'LOGIN_MFA') {
        return authError(401, 'AUTH_MFA_INVALID', 'MFA verification failed');
      }
      const claim = await this.idempotency.claim(trx, {
        companyId,
        actorId: challenge.user_id,
        scope: 'AUTH-07',
        key: idempotencyKey,
        requestHash,
      });
      if (claim.replay) {
        const safe = claim.responseJson as Record<string, JsonValue>;
        if (typeof safe.session_id !== 'string') {
          return authError(401, 'AUTH_MFA_INVALID', 'MFA verification failed');
        }
        return this.replayIssuedSession(trx, safe.session_id);
      }
      this.rateLimiter.checkMfa(challenge.user_id);
      if (challenge.status !== 'PENDING' || challenge.expires_at <= new Date()) {
        if (challenge.status === 'PENDING') {
          await sql`UPDATE auth_challenges SET status='EXPIRED', version_no=version_no+1, updated_at=now() WHERE id=${challenge.id}`.execute(
            trx,
          );
        }
        await this.idempotency.abandon(trx, claim.id);
        return authError(401, 'AUTH_CHALLENGE_EXPIRED', 'MFA challenge expired');
      }
      if (challenge.factor_status !== 'ACTIVE') {
        await this.idempotency.abandon(trx, claim.id);
        return authError(401, 'AUTH_MFA_INVALID', 'MFA verification failed');
      }
      let verified = false;
      let totpCounter: number | null = null;
      let recoveryId: string | null = null;
      if (input.method === 'TOTP' && challenge.secret_ciphertext) {
        const secret = decryptSecret(challenge.secret_ciphertext, this.config.encryption.key);
        totpCounter = matchingTotpCounter(secret, input.code);
        const priorCounter = challenge.factor_last_used_at
          ? Math.floor(challenge.factor_last_used_at.getTime() / 30_000)
          : null;
        verified = totpCounter !== null && (priorCounter === null || totpCounter > priorCounter);
      } else if (input.method === 'RECOVERY' && challenge.user_mfa_factor_id) {
        const recovery = await sql<{ id: string }>`
          SELECT id FROM user_mfa_recovery_codes
          WHERE company_id = ${companyId} AND user_id = ${challenge.user_id}
            AND user_mfa_factor_id = ${challenge.user_mfa_factor_id}
            AND code_hash_key_id = ${this.config.tokenHmac.keyId}
            AND code_hash = ${codeFingerprint}
            AND consumed_at IS NULL AND revoked_at IS NULL
          FOR UPDATE
        `.execute(trx);
        recoveryId = recovery.rows[0]?.id ?? null;
        verified = Boolean(recoveryId);
      }
      if (!verified) {
        const nextAttempts = challenge.attempt_count + 1;
        await sql`
          UPDATE auth_challenges SET attempt_count=${nextAttempts},
            status=CASE WHEN ${nextAttempts} >= max_attempts THEN 'CANCELLED' ELSE status END,
            version_no=version_no+1, updated_at=now() WHERE id=${challenge.id}
        `.execute(trx);
        await this.audit.append(trx, {
          companyId,
          actorUserId: challenge.user_id,
          actorType: 'USER',
          action: 'auth.mfa.failed',
          entityType: 'auth_challenge',
          entityId: challenge.id,
          requestId,
          after: { attempt_count: nextAttempts },
        });
        await this.idempotency.abandon(trx, claim.id);
        return authError(401, 'AUTH_MFA_INVALID', 'MFA verification failed');
      }
      if (
        !challenge.active ||
        challenge.account_status !== 'ACTIVE' ||
        !challenge.password_hash ||
        challenge.password_change_required
      ) {
        await this.idempotency.abandon(trx, claim.id);
        return authError(401, 'AUTH_INVALID_CREDENTIALS', 'Invalid credentials');
      }
      const loginMetadata = await sql<{ response_json: Record<string, JsonValue> }>`
        SELECT response_json FROM idempotency_keys
        WHERE company_id = ${companyId} AND resource_type = 'auth_challenge'
          AND resource_id = ${challenge.id}
        ORDER BY created_at DESC LIMIT 1
      `.execute(trx);
      const metadata = loginMetadata.rows[0]?.response_json;
      const clientType = metadata?.client_type;
      const clientName =
        metadata && typeof metadata.client_name === 'string' ? metadata.client_name : undefined;
      if (
        clientType !== 'OPERATIONS_WEB' &&
        clientType !== 'POS_WEB' &&
        clientType !== 'DRIVER_WEB'
      ) {
        await this.idempotency.abandon(trx, claim.id);
        return authError(409, 'STATE_CONFLICT', 'Login challenge metadata is unavailable');
      }
      const verifiedAt = new Date();
      const user: LoginUserRow = {
        id: challenge.user_id,
        company_id: companyId,
        username: challenge.username,
        password_hash: challenge.password_hash,
        account_status: challenge.account_status,
        active: challenge.active,
        mfa_enabled: challenge.mfa_enabled,
        password_change_required: challenge.password_change_required,
      };
      const issue = await this.issueSession(
        trx,
        user,
        {
          client_type: clientType,
          ...(clientName ? { client_name: clientName } : {}),
        },
        input.method === 'TOTP' ? 'TOTP' : 'RECOVERY',
        verifiedAt,
      );
      await sql`
        UPDATE auth_challenges SET status='CONSUMED', verified_at=${verifiedAt}, consumed_at=${verifiedAt},
          version_no=version_no+1, updated_at=${verifiedAt} WHERE id=${challenge.id}
      `.execute(trx);
      const factorUsedAt = totpCounter === null ? verifiedAt : new Date(totpCounter * 30_000);
      await sql`
        UPDATE user_mfa_factors SET
          last_used_at=${factorUsedAt}, updated_at=${verifiedAt}
          WHERE id=${challenge.user_mfa_factor_id}
      `.execute(trx);
      if (recoveryId) {
        await sql`
          UPDATE user_mfa_recovery_codes SET consumed_at=${verifiedAt}, version_no=version_no+1,
            updated_at=${verifiedAt}, updated_by=${challenge.user_id} WHERE id=${recoveryId}
        `.execute(trx);
        await this.audit.append(trx, {
          companyId,
          actorUserId: challenge.user_id,
          actorType: 'USER',
          action: 'auth.mfa.recovery_code_used',
          entityType: 'user_mfa_factor',
          entityId: challenge.user_mfa_factor_id!,
          requestId,
          after: { used: true },
        });
        await this.outbox.append(trx, {
          companyId,
          aggregateType: 'user_mfa_factor',
          aggregateId: challenge.user_mfa_factor_id!,
          eventType: 'security.mfa.recovery_code_used',
          requestId,
        });
      }
      await this.audit.append(trx, {
        companyId,
        actorUserId: challenge.user_id,
        actorType: 'USER',
        action: 'auth.mfa.verified',
        entityType: 'auth_challenge',
        entityId: challenge.id,
        requestId,
        after: { method: input.method },
      });
      await this.audit.append(trx, {
        companyId,
        actorUserId: challenge.user_id,
        actorType: 'USER',
        action: 'auth.login.succeeded',
        entityType: 'user_session',
        entityId: issue.data.session_id,
        requestId,
        after: { client_type: clientType, mfa_level: issue.data.mfa_level },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: challenge.user_id,
        responseCode: 200,
        responseJson: this.safeIssue(issue.data),
        resourceType: 'user_session',
        resourceId: issue.data.session_id,
      });
      return {
        status: 200,
        data: issue.data,
        refreshToken: issue.refreshToken,
        csrfToken: issue.csrfToken,
      } satisfies AuthFlowResult;
    });
    if (isInternalAuthError(result)) throw new AppError(result.status, result.code, result.message);
    if (result.status === 200) {
      await sql`
        UPDATE users u SET last_login_at=now(),updated_at=now()
        FROM auth_challenges ch
        WHERE ch.id=${input.challenge_id} AND ch.company_id=${companyId}
          AND u.id=ch.user_id AND u.company_id=ch.company_id
      `.execute(this.db);
    }
    return result;
  }

  async refresh(
    refreshToken: string,
    csrfToken: string,
    idempotencyKey: string,
    requestId: string,
  ): Promise<AuthFlowResult> {
    const tokenHash = hmacHex(refreshToken, this.config.tokenHmac.key);
    const requestHash = this.idempotency.requestHash({ token_fingerprint: tokenHash });
    const result = await this.db.transaction().execute(async (trx) => {
      const selected = await this.selectRefresh(trx, tokenHash);
      if (!selected) {
        this.rateLimiter.checkRefresh(tokenHash);
        return authError(401, 'AUTH_REFRESH_INVALID', 'Refresh token is invalid');
      }
      if (hmacHex(csrfToken, this.config.tokenHmac.key) !== selected.csrf_token_hash) {
        return authError(403, 'AUTH_CSRF_FAILED', 'CSRF validation failed');
      }
      if (selected.consumed_at) {
        if (
          selected.rotation_idempotency_key === idempotencyKey &&
          selected.rotation_request_hash === requestHash &&
          selected.replaced_by_refresh_token_id
        ) {
          return this.replayRefresh(trx, selected, requestId);
        }
        await this.compromiseFamily(trx, selected, requestId);
        return authError(401, 'AUTH_REFRESH_REUSED', 'Refresh token reuse was detected');
      }
      this.rateLimiter.checkRefresh(tokenHash);
      if (!this.refreshStateUsable(selected)) {
        return authError(401, 'AUTH_SESSION_REVOKED', 'Session is no longer active');
      }
      const claim = await this.idempotency.claim(trx, {
        companyId: selected.company_id,
        actorId: selected.user_id,
        scope: 'AUTH-02',
        key: idempotencyKey,
        requestHash,
      });
      if (claim.replay) return this.replayRefresh(trx, selected, requestId);

      const successorId = randomUUID();
      const successor = randomOpaqueToken();
      const now = new Date();
      const newIdle = new Date(
        Math.min(
          now.getTime() + this.config.auth.sessionIdleSeconds * 1000,
          selected.absolute_expires_at.getTime(),
        ),
      );
      const retryUntil = new Date(now.getTime() + this.config.auth.retryRecoverySeconds * 1000);
      const encrypted = encryptSecret(
        successor,
        this.config.encryption.key,
        this.config.encryption.keyId,
      );
      const sequence = BigInt(selected.sequence_no) + 1n;
      await sql`
        INSERT INTO refresh_tokens(
          id, company_id, refresh_token_family_id, sequence_no, parent_refresh_token_id,
          token_hash, token_hash_key_id, issued_at, expires_at,
          retry_token_ciphertext, retry_encryption_key_id, retry_recoverable_until
        ) VALUES (
          ${successorId}, ${selected.company_id}, ${selected.refresh_token_family_id},
          ${sequence.toString()}, ${selected.token_id}, ${hmacHex(successor, this.config.tokenHmac.key)},
          ${this.config.tokenHmac.keyId}, ${now}, ${newIdle}, ${encrypted.ciphertext},
          ${encrypted.keyId}, ${retryUntil}
        )
      `.execute(trx);
      await sql`
        UPDATE refresh_tokens SET consumed_at = ${now}, replaced_by_refresh_token_id = ${successorId},
          rotation_idempotency_key = ${idempotencyKey}, rotation_request_hash = ${requestHash},
          version_no = version_no + 1, updated_at = ${now}
        WHERE id = ${selected.token_id}
      `.execute(trx);
      await sql`
        UPDATE refresh_token_families SET latest_sequence_no = ${sequence.toString()},
          version_no = version_no + 1, updated_at = ${now}, updated_by = ${selected.user_id}
        WHERE id = ${selected.refresh_token_family_id}
      `.execute(trx);
      await sql`
        UPDATE user_sessions SET last_seen_at = ${now}, idle_expires_at = ${newIdle},
          version_no = version_no + 1, updated_at = ${now}, updated_by = ${selected.user_id}
        WHERE id = ${selected.id}
      `.execute(trx);
      const data = this.accessData({ ...selected, version_no: selected.version_no + 1 }, newIdle);
      await this.audit.append(trx, {
        companyId: selected.company_id,
        actorUserId: selected.user_id,
        actorType: 'USER',
        action: 'auth.refresh.rotated',
        entityType: 'user_session',
        entityId: selected.id,
        requestId,
        after: { sequence_no: sequence.toString() },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: selected.user_id,
        responseCode: 200,
        responseJson: this.safeIssue(data),
        resourceType: 'user_session',
        resourceId: selected.id,
      });
      return { status: 200, data, refreshToken: successor, csrfToken } satisfies AuthFlowResult;
    });
    if (isInternalAuthError(result)) {
      throw new AppError(result.status, result.code, result.message);
    }
    return result;
  }

  async logout(input: {
    actor?: ActorContext;
    refreshToken?: string;
    idempotencyKey: string;
    requestId: string;
  }): Promise<void> {
    const tokenHash = input.refreshToken
      ? hmacHex(input.refreshToken, this.config.tokenHmac.key)
      : null;
    await this.db.transaction().execute(async (trx) => {
      let sessionId = input.actor?.sessionId;
      let companyId = input.actor?.companyId;
      let userId = input.actor?.userId;
      if (!sessionId && tokenHash) {
        const selected = await this.selectRefresh(trx, tokenHash);
        sessionId = selected?.id;
        companyId = selected?.company_id;
        userId = selected?.user_id;
      }
      if (!sessionId || !companyId || !userId) return;
      const requestHash = this.idempotency.requestHash({ session_id: sessionId });
      const claim = await this.idempotency.claim(trx, {
        companyId,
        actorId: userId,
        scope: 'AUTH-03',
        key: input.idempotencyKey,
        requestHash,
      });
      if (claim.replay) return;
      await this.revokeSessionRows(trx, companyId, sessionId, userId, 'USER_LOGOUT');
      await this.audit.append(trx, {
        companyId,
        actorUserId: userId,
        actorType: 'USER',
        action: 'auth.session.revoked',
        entityType: 'user_session',
        entityId: sessionId,
        requestId: input.requestId,
        after: { reason: 'USER_LOGOUT' },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: userId,
        responseCode: 204,
        responseJson: { session_id: sessionId, revoked: true },
        resourceType: 'user_session',
        resourceId: sessionId,
      });
    });
  }

  async validateAccessToken(token: string, requestId: string): Promise<ActorContext> {
    let claims: AccessClaims;
    try {
      claims = verifyAccessToken(token, this.config.jwt.publicKeyPem, {
        issuer: this.config.jwt.issuer,
        audience: this.config.jwt.audience,
        clockSkewSeconds: this.config.auth.clockSkewSeconds,
      });
    } catch (error) {
      const expired = error instanceof Error && error.message === 'expired token';
      throw new AppError(
        401,
        expired ? 'AUTH_ACCESS_TOKEN_EXPIRED' : 'AUTHENTICATION_REQUIRED',
        expired ? 'Access token expired' : 'Authentication required',
      );
    }
    const selected = await sql<SessionRow>`
      SELECT s.id, s.company_id, s.user_id, s.status, s.security_epoch, s.csrf_token_hash,
             s.idle_expires_at, s.absolute_expires_at, s.mfa_level, s.mfa_verified_at,
             s.version_no, u.account_status, u.active AS user_active
      FROM user_sessions s JOIN users u ON u.id = s.user_id AND u.company_id = s.company_id
      WHERE s.id = ${claims.session_id} AND s.company_id = ${claims.company_id} AND s.user_id = ${claims.sub}
    `.execute(this.db);
    const row = selected.rows[0];
    if (!row || !this.sessionUsable(row) || row.security_epoch !== claims.security_epoch) {
      throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Session is no longer active');
    }
    return {
      userId: row.user_id,
      companyId: row.company_id,
      sessionId: row.id,
      securityEpoch: row.security_epoch,
      requestId,
    };
  }

  async listSessions(actor: ActorContext): Promise<Record<string, JsonValue>[]> {
    const result = await sql<{
      id: string;
      status: string;
      client_type: string;
      client_name: string | null;
      auth_time: Date;
      last_seen_at: Date;
      idle_expires_at: Date;
      absolute_expires_at: Date;
      mfa_level: string;
      version_no: number;
    }>`
      SELECT id, status, client_type, client_name, auth_time, last_seen_at,
             idle_expires_at, absolute_expires_at, mfa_level, version_no
      FROM user_sessions
      WHERE company_id = ${actor.companyId} AND user_id = ${actor.userId}
      ORDER BY created_at DESC
    `.execute(this.db);
    return result.rows.map((row) => ({
      ...row,
      auth_time: row.auth_time.toISOString(),
      last_seen_at: row.last_seen_at.toISOString(),
      idle_expires_at: row.idle_expires_at.toISOString(),
      absolute_expires_at: row.absolute_expires_at.toISOString(),
      current: row.id === actor.sessionId,
    }));
  }

  async revokeOwnedSession(
    actor: ActorContext,
    sessionId: string,
    expectedVersion: number,
    idempotencyKey: string,
  ): Promise<Record<string, JsonValue>> {
    return this.revokeTargetSession(
      actor,
      actor.userId,
      sessionId,
      expectedVersion,
      idempotencyKey,
      'AUTH-13',
      'SELF_REVOKE',
    );
  }

  async revokeUserSessions(
    actor: ActorContext,
    targetUserId: string,
    sessionId: string | undefined,
    expectedVersion: number | undefined,
    idempotencyKey: string,
    reason: string,
  ): Promise<Record<string, JsonValue>> {
    if (sessionId && expectedVersion) {
      return this.revokeTargetSession(
        actor,
        targetUserId,
        sessionId,
        expectedVersion,
        idempotencyKey,
        'IAM-09',
        reason,
      );
    }
    const requestHash = this.idempotency.requestHash({ targetUserId, all: true, reason });
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'IAM-09',
        key: idempotencyKey,
        requestHash,
      });
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      const sessions = await sql<{ id: string }>`
        SELECT id FROM user_sessions
        WHERE company_id = ${actor.companyId} AND user_id = ${targetUserId} AND status = 'ACTIVE'
        FOR UPDATE
      `.execute(trx);
      for (const session of sessions.rows) {
        await this.revokeSessionRows(trx, actor.companyId, session.id, actor.userId, reason);
      }
      const response = { user_id: targetUserId, revoked_session_count: sessions.rows.length };
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'auth.session.revoked',
        entityType: 'user',
        entityId: targetUserId,
        requestId: actor.requestId,
        after: { reason, revoked_session_count: sessions.rows.length },
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'user',
        aggregateId: targetUserId,
        eventType: 'security.user_sessions.revoked',
        requestId: actor.requestId,
        payload: { reason, revoked_session_count: sessions.rows.length },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: response,
        resourceType: 'user',
        resourceId: targetUserId,
      });
      return response;
    });
  }

  private async revokeTargetSession(
    actor: ActorContext,
    targetUserId: string,
    sessionId: string,
    expectedVersion: number,
    idempotencyKey: string,
    operation: string,
    reason: string,
  ): Promise<Record<string, JsonValue>> {
    const requestHash = this.idempotency.requestHash({
      targetUserId,
      sessionId,
      expectedVersion,
      reason,
    });
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: operation,
        key: idempotencyKey,
        requestHash,
      });
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      const found = await sql<{ version_no: number; status: string }>`
        SELECT version_no, status FROM user_sessions
        WHERE id = ${sessionId} AND company_id = ${actor.companyId} AND user_id = ${targetUserId}
        FOR UPDATE
      `.execute(trx);
      const row = found.rows[0];
      if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
      if (row.version_no !== expectedVersion)
        throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
      if (row.status === 'ACTIVE') {
        await this.revokeSessionRows(trx, actor.companyId, sessionId, actor.userId, reason);
      }
      const response = {
        session_id: sessionId,
        status: 'REVOKED',
        version_no: row.status === 'ACTIVE' ? row.version_no + 1 : row.version_no,
      };
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'auth.session.revoked',
        entityType: 'user_session',
        entityId: sessionId,
        requestId: actor.requestId,
        before: row,
        after: response,
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'user_session',
        aggregateId: sessionId,
        eventType: 'security.session.revoked',
        requestId: actor.requestId,
        payload: { reason },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: response,
        resourceType: 'user_session',
        resourceId: sessionId,
      });
      return response;
    });
  }

  private async issueSession(
    trx: Transaction<DatabaseSchema>,
    user: LoginUserRow,
    input: { client_type: 'OPERATIONS_WEB' | 'POS_WEB' | 'DRIVER_WEB'; client_name?: string },
    mfaLevel: 'NONE' | 'TOTP' | 'RECOVERY',
    mfaVerifiedAt: Date | null,
  ): Promise<SessionIssue> {
    await sql`SELECT id FROM users WHERE id=${user.id} AND company_id=${user.company_id} FOR UPDATE`.execute(
      trx,
    );
    const active = await sql<{ count: number }>`
      SELECT count(*)::int AS count FROM user_sessions
      WHERE company_id = ${user.company_id} AND user_id = ${user.id} AND status = 'ACTIVE'
        AND idle_expires_at > now() AND absolute_expires_at > now()
    `.execute(trx);
    if ((active.rows[0]?.count ?? 0) >= this.config.auth.maxActiveSessions) {
      throw new AppError(429, 'AUTH_RATE_LIMITED', 'Maximum active sessions reached');
    }
    const now = new Date();
    const idleExpiresAt = new Date(now.getTime() + this.config.auth.sessionIdleSeconds * 1000);
    const absoluteExpiresAt = new Date(
      now.getTime() + this.config.auth.sessionAbsoluteSeconds * 1000,
    );
    const sessionId = randomUUID();
    const familyId = randomUUID();
    const tokenId = randomUUID();
    const csrfToken = randomOpaqueToken();
    const refreshToken = randomOpaqueToken();
    const retryUntil = new Date(now.getTime() + this.config.auth.retryRecoverySeconds * 1000);
    const encrypted = encryptSecret(
      refreshToken,
      this.config.encryption.key,
      this.config.encryption.keyId,
    );
    await sql`
      INSERT INTO user_sessions(
        id, company_id, user_id, client_type, client_name, auth_time, last_seen_at,
        idle_expires_at, absolute_expires_at, mfa_level, mfa_verified_at, csrf_token_hash, created_by
      ) VALUES (
        ${sessionId}, ${user.company_id}, ${user.id}, ${input.client_type}, ${input.client_name ?? null},
        ${now}, ${now}, ${idleExpiresAt}, ${absoluteExpiresAt}, ${mfaLevel}, ${mfaVerifiedAt},
        ${hmacHex(csrfToken, this.config.tokenHmac.key)}, ${user.id}
      )
    `.execute(trx);
    await sql`
      INSERT INTO refresh_token_families(
        id, company_id, user_session_id, latest_sequence_no, absolute_expires_at, created_by
      ) VALUES (${familyId}, ${user.company_id}, ${sessionId}, 1, ${absoluteExpiresAt}, ${user.id})
    `.execute(trx);
    await sql`
      INSERT INTO refresh_tokens(
        id, company_id, refresh_token_family_id, sequence_no, token_hash, token_hash_key_id,
        issued_at, expires_at, retry_token_ciphertext, retry_encryption_key_id, retry_recoverable_until
      ) VALUES (
        ${tokenId}, ${user.company_id}, ${familyId}, 1,
        ${hmacHex(refreshToken, this.config.tokenHmac.key)}, ${this.config.tokenHmac.keyId},
        ${now}, ${idleExpiresAt}, ${encrypted.ciphertext}, ${encrypted.keyId}, ${retryUntil}
      )
    `.execute(trx);
    return {
      data: this.accessData(
        {
          id: sessionId,
          company_id: user.company_id,
          user_id: user.id,
          status: 'ACTIVE',
          security_epoch: 1,
          csrf_token_hash: hmacHex(csrfToken, this.config.tokenHmac.key),
          idle_expires_at: idleExpiresAt,
          absolute_expires_at: absoluteExpiresAt,
          mfa_level: mfaLevel,
          mfa_verified_at: mfaVerifiedAt,
          version_no: 1,
          account_status: user.account_status,
          user_active: user.active,
        },
        idleExpiresAt,
      ),
      refreshToken,
      csrfToken,
    };
  }

  private accessData(session: SessionRow, refreshExpiresAt: Date): AccessTokenData {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const signed = signAccessToken(
      {
        iss: this.config.jwt.issuer,
        aud: this.config.jwt.audience,
        sub: session.user_id,
        session_id: session.id,
        company_id: session.company_id,
        security_epoch: session.security_epoch,
      },
      this.config.jwt.privateKeyPem,
      this.config.jwt.accessTtlSeconds,
      nowSeconds,
    );
    return {
      token_type: 'Bearer',
      access_token: signed.token,
      expires_in: this.config.jwt.accessTtlSeconds,
      expires_at: new Date(signed.claims.exp * 1000).toISOString(),
      refresh_expires_at: refreshExpiresAt.toISOString(),
      session_id: session.id,
      mfa_level: session.mfa_level,
    };
  }

  private safeIssue(data: AccessTokenData): Record<string, JsonValue> {
    return {
      kind: 'SESSION',
      expires_in: data.expires_in,
      expires_at: data.expires_at,
      refresh_expires_at: data.refresh_expires_at,
      session_id: data.session_id,
      mfa_level: data.mfa_level,
    };
  }

  private async replayLogin(
    trx: Transaction<DatabaseSchema>,
    user: LoginUserRow,
    response: JsonValue | undefined,
    idempotencyKey: string,
  ): Promise<AuthFlowResult> {
    const safe = response as Record<string, JsonValue> | undefined;
    if (safe?.kind === 'MFA_CHALLENGE' && typeof safe.challenge_id === 'string') {
      if (typeof safe.expires_at !== 'string') {
        throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Original login result is unavailable');
      }
      return {
        status: 202,
        data: {
          challenge_id: safe.challenge_id,
          challenge_token: this.deterministicChallengeToken(
            user.company_id,
            idempotencyKey,
            user.id,
            'LOGIN_MFA',
          ),
          allowed_methods: ['TOTP', 'RECOVERY'],
          expires_at: safe.expires_at,
        },
      };
    }
    if (safe?.kind !== 'SESSION' || typeof safe.session_id !== 'string') {
      throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Original login result is unavailable');
    }
    const selected = await sql<
      SessionRow & { retry_token_ciphertext: Buffer | null; retry_recoverable_until: Date | null }
    >`
      SELECT s.id, s.company_id, s.user_id, s.status, s.security_epoch, s.csrf_token_hash,
             s.idle_expires_at, s.absolute_expires_at, s.mfa_level, s.mfa_verified_at,
             s.version_no, u.account_status, u.active AS user_active,
             t.retry_token_ciphertext, t.retry_recoverable_until
      FROM user_sessions s
      JOIN users u ON u.id = s.user_id AND u.company_id = s.company_id
      JOIN refresh_token_families f ON f.user_session_id = s.id
      JOIN refresh_tokens t ON t.refresh_token_family_id = f.id AND t.sequence_no = 1
      WHERE s.id = ${safe.session_id} AND s.company_id = ${user.company_id}
      FOR UPDATE OF s, f, t
    `.execute(trx);
    const row = selected.rows[0];
    if (
      !row?.retry_token_ciphertext ||
      !row.retry_recoverable_until ||
      row.retry_recoverable_until <= new Date()
    ) {
      throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Safe login retry window has expired');
    }
    const refreshToken = decryptSecret(row.retry_token_ciphertext, this.config.encryption.key);
    const csrfToken = randomOpaqueToken();
    await sql`
      UPDATE user_sessions SET csrf_token_hash = ${hmacHex(csrfToken, this.config.tokenHmac.key)},
        security_epoch = security_epoch + 1, version_no = version_no + 1,
        updated_at = now(), updated_by = ${row.user_id}
      WHERE id = ${row.id}
    `.execute(trx);
    const updated = {
      ...row,
      security_epoch: row.security_epoch + 1,
      version_no: row.version_no + 1,
    };
    return {
      status: 200,
      data: this.accessData(updated, row.idle_expires_at),
      refreshToken,
      csrfToken,
    };
  }

  private async replayIssuedSession(
    trx: Transaction<DatabaseSchema>,
    sessionId: string,
  ): Promise<AuthFlowResult | InternalAuthError> {
    const selected = await sql<
      SessionRow & {
        retry_token_ciphertext: Buffer | null;
        retry_recoverable_until: Date | null;
      }
    >`
      SELECT s.id, s.company_id, s.user_id, s.status, s.security_epoch, s.csrf_token_hash,
             s.idle_expires_at, s.absolute_expires_at, s.mfa_level, s.mfa_verified_at,
             s.version_no, u.account_status, u.active AS user_active,
             t.retry_token_ciphertext, t.retry_recoverable_until
      FROM user_sessions s
      JOIN users u ON u.id=s.user_id AND u.company_id=s.company_id
      JOIN refresh_token_families f ON f.user_session_id=s.id
      JOIN refresh_tokens t ON t.refresh_token_family_id=f.id AND t.sequence_no=1
      WHERE s.id=${sessionId} FOR UPDATE OF s, f, t
    `.execute(trx);
    const row = selected.rows[0];
    if (
      !row?.retry_token_ciphertext ||
      !row.retry_recoverable_until ||
      row.retry_recoverable_until <= new Date()
    ) {
      return authError(409, 'IDEMPOTENCY_CONFLICT', 'Safe authentication retry window has expired');
    }
    const csrfToken = randomOpaqueToken();
    await sql`
      UPDATE user_sessions SET csrf_token_hash=${hmacHex(csrfToken, this.config.tokenHmac.key)},
        security_epoch=security_epoch+1, version_no=version_no+1, updated_at=now()
      WHERE id=${row.id}
    `.execute(trx);
    const updated = {
      ...row,
      security_epoch: row.security_epoch + 1,
      version_no: row.version_no + 1,
    };
    return {
      status: 200,
      data: this.accessData(updated, row.idle_expires_at),
      refreshToken: decryptSecret(row.retry_token_ciphertext, this.config.encryption.key),
      csrfToken,
    };
  }

  private deterministicChallengeToken(
    companyId: string,
    key: string,
    userId: string,
    purpose: string,
  ): string {
    return Buffer.from(
      hmacHex(`challenge:${companyId}:${key}:${userId}:${purpose}`, this.config.tokenHmac.key),
      'hex',
    ).toString('base64url');
  }

  private async selectRefresh(
    trx: Transaction<DatabaseSchema>,
    tokenHash: string,
  ): Promise<RefreshRow | undefined> {
    const selected = await sql<RefreshRow>`
      SELECT s.id, s.company_id, s.user_id, s.status, s.security_epoch, s.csrf_token_hash,
             s.idle_expires_at, s.absolute_expires_at, s.mfa_level, s.mfa_verified_at,
             s.version_no, u.account_status, u.active AS user_active,
             t.id AS token_id, t.refresh_token_family_id, t.sequence_no, t.consumed_at,
             t.revoked_at AS token_revoked_at, t.rotation_idempotency_key,
             t.rotation_request_hash, t.replaced_by_refresh_token_id,
             t.retry_token_ciphertext, t.retry_encryption_key_id, t.retry_recoverable_until,
             t.expires_at AS token_expires_at, f.status AS family_status,
             f.absolute_expires_at AS family_absolute_expires_at
      FROM refresh_tokens t
      JOIN refresh_token_families f ON f.id = t.refresh_token_family_id AND f.company_id = t.company_id
      JOIN user_sessions s ON s.id = f.user_session_id AND s.company_id = f.company_id
      JOIN users u ON u.id = s.user_id AND u.company_id = s.company_id
      WHERE t.token_hash_key_id = ${this.config.tokenHmac.keyId} AND t.token_hash = ${tokenHash}
      FOR UPDATE OF t, f, s, u
    `.execute(trx);
    return selected.rows[0];
  }

  private sessionUsable(row: SessionRow): boolean {
    const now = new Date();
    return (
      row.status === 'ACTIVE' &&
      row.user_active &&
      row.account_status === 'ACTIVE' &&
      row.idle_expires_at > now &&
      row.absolute_expires_at > now
    );
  }

  private refreshStateUsable(row: RefreshRow): boolean {
    const now = new Date();
    return (
      this.sessionUsable(row) &&
      row.family_status === 'ACTIVE' &&
      !row.token_revoked_at &&
      row.token_expires_at > now &&
      row.family_absolute_expires_at > now
    );
  }

  private async replayRefresh(
    trx: Transaction<DatabaseSchema>,
    parent: RefreshRow,
    requestId: string,
  ): Promise<AuthFlowResult | InternalAuthError> {
    if (!parent.replaced_by_refresh_token_id)
      return authError(401, 'AUTH_REFRESH_REUSED', 'Refresh token reuse was detected');
    const successor = await sql<{
      retry_token_ciphertext: Buffer | null;
      retry_recoverable_until: Date | null;
      expires_at: Date;
    }>`
      SELECT retry_token_ciphertext, retry_recoverable_until, expires_at
      FROM refresh_tokens WHERE id = ${parent.replaced_by_refresh_token_id}
      FOR UPDATE
    `.execute(trx);
    const row = successor.rows[0];
    if (
      !row?.retry_token_ciphertext ||
      !row.retry_recoverable_until ||
      row.retry_recoverable_until <= new Date()
    ) {
      await this.compromiseFamily(trx, parent, requestId);
      return authError(401, 'AUTH_REFRESH_REUSED', 'Refresh token reuse was detected');
    }
    return {
      status: 200,
      data: this.accessData(parent, row.expires_at),
      refreshToken: decryptSecret(row.retry_token_ciphertext, this.config.encryption.key),
    };
  }

  private async compromiseFamily(
    trx: Transaction<DatabaseSchema>,
    row: RefreshRow,
    requestId: string,
  ): Promise<void> {
    await sql`
      UPDATE refresh_token_families SET status = 'COMPROMISED', revoked_at = now(),
        compromised_at = now(), revocation_reason = 'REFRESH_TOKEN_REUSE',
        version_no = version_no + 1, updated_at = now()
      WHERE id = ${row.refresh_token_family_id} AND status = 'ACTIVE'
    `.execute(trx);
    await sql`
      UPDATE user_sessions SET status = 'COMPROMISED', revoked_at = now(),
        revocation_reason = 'REFRESH_TOKEN_REUSE', security_epoch = security_epoch + 1,
        version_no = version_no + 1, updated_at = now()
      WHERE id = ${row.id} AND status = 'ACTIVE'
    `.execute(trx);
    await sql`
      UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, now()),
        revocation_reason = COALESCE(revocation_reason, 'REFRESH_TOKEN_REUSE'),
        retry_token_ciphertext = NULL, retry_encryption_key_id = NULL,
        retry_recoverable_until = NULL, version_no = version_no + 1, updated_at = now()
      WHERE refresh_token_family_id = ${row.refresh_token_family_id} AND expires_at > now()
    `.execute(trx);
    await this.audit.append(trx, {
      companyId: row.company_id,
      actorUserId: row.user_id,
      actorType: 'SYSTEM',
      action: 'auth.refresh.reuse_detected',
      entityType: 'user_session',
      entityId: row.id,
      requestId,
      after: { status: 'COMPROMISED' },
    });
    await this.outbox.append(trx, {
      companyId: row.company_id,
      aggregateType: 'user_session',
      aggregateId: row.id,
      eventType: 'security.refresh_token.reuse_detected',
      requestId,
      payload: { status: 'COMPROMISED' },
    });
  }

  private async revokeSessionRows(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    sessionId: string,
    actorId: string,
    reason: string,
  ): Promise<void> {
    await sql`
      UPDATE user_sessions SET status = 'REVOKED', revoked_at = COALESCE(revoked_at, now()),
        revoked_by = COALESCE(revoked_by, ${actorId}), revocation_reason = COALESCE(revocation_reason, ${reason}),
        security_epoch = security_epoch + CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END,
        version_no = version_no + CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END,
        updated_at = now(), updated_by = ${actorId}
      WHERE id = ${sessionId} AND company_id = ${companyId}
    `.execute(trx);
    await sql`
      UPDATE refresh_token_families SET status = 'REVOKED', revoked_at = COALESCE(revoked_at, now()),
        revoked_by = COALESCE(revoked_by, ${actorId}), revocation_reason = COALESCE(revocation_reason, ${reason}),
        version_no = version_no + CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END,
        updated_at = now(), updated_by = ${actorId}
      WHERE user_session_id = ${sessionId} AND company_id = ${companyId}
    `.execute(trx);
    await sql`
      UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, now()),
        revocation_reason = COALESCE(revocation_reason, ${reason}), retry_token_ciphertext = NULL,
        retry_encryption_key_id = NULL, retry_recoverable_until = NULL,
        version_no = version_no + CASE WHEN revoked_at IS NULL THEN 1 ELSE 0 END, updated_at = now()
      WHERE refresh_token_family_id IN (
        SELECT id FROM refresh_token_families WHERE user_session_id = ${sessionId} AND company_id = ${companyId}
      )
    `.execute(trx);
  }

  private async auditLoginFailure(
    companyId: string,
    entityId: string,
    requestId: string,
  ): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await this.audit.append(trx, {
        companyId,
        actorUserId: null,
        actorType: 'SYSTEM',
        action: 'auth.login.failed',
        entityType: 'authentication_attempt',
        entityId,
        requestId,
        after: { outcome: 'FAILED' },
      });
    });
  }
}
