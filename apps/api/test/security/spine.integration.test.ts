import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { ServerConfig } from '@tbpsr/config';
import type { Database, JsonValue } from '@tbpsr/database';
import { hashPassword, totpCode } from '@tbpsr/security';
import { createTestDatabase, TEST_IDS } from '@tbpsr/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyRequest } from 'fastify';
import { AppError, type ActorContext } from '../../src/common/contracts.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { AuthRateLimiter } from '../../src/modules/authentication/auth-rate-limiter.service.js';
import { AuthService } from '../../src/modules/authentication/auth.service.js';
import { MfaService } from '../../src/modules/authentication/mfa.service.js';
import { HostnameAdministrationService } from '../../src/modules/hostname-resolution/hostname-administration.service.js';
import { HostnameResolutionService } from '../../src/modules/hostname-resolution/hostname-resolution.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { IamAdministrationService } from '../../src/modules/identity-access/iam-administration.service.js';
import { ContextService } from '../../src/modules/organization-context/context.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const config = {
  nodeEnv: 'test',
  appEnv: 'test',
  databaseUrl: 'postgresql://test:test@localhost/test',
  apiPort: 4000,
  allowedOrigins: ['https://ops.test'],
  trustedProxyCidrs: ['127.0.0.1/32'],
  trustedHostHeader: 'x-tbpsr-routed-host',
  jwt: {
    issuer: 'https://api.test',
    audience: 'tbpsr-operations',
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    accessTtlSeconds: 600,
  },
  tokenHmac: { keyId: 'test-hmac-v1', key: Buffer.alloc(32, 11) },
  encryption: { keyId: 'test-envelope-v1', key: Buffer.alloc(32, 22) },
  password: { pepperId: 'test-pepper-v1', pepper: 'test-only-pepper-that-is-long-enough' },
  hostnameCache: { positiveTtlSeconds: 300, negativeTtlSeconds: 60 },
  auth: {
    sessionIdleSeconds: 43_200,
    sessionAbsoluteSeconds: 604_800,
    challengeTtlSeconds: 300,
    retryRecoverySeconds: 30,
    maxActiveSessions: 5,
  },
} as const satisfies ServerConfig;

function stringValue(value: JsonValue | undefined, name: string): string {
  if (typeof value !== 'string') throw new Error(`${name} was not a string`);
  return value;
}

function stringArray(value: JsonValue | undefined, name: string): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string'))
    throw new Error(`${name} was not a string array`);
  return value;
}

describe('F0-A secure tenant context spine', () => {
  let db: Database;
  let close: () => Promise<void>;
  let auth: AuthService;
  let access: AccessPolicyService;
  let iam: IamAdministrationService;
  let context: ContextService;
  let hostname: HostnameResolutionService;
  let hostnameAdmin: HostnameAdministrationService;
  let mfa: MfaService;
  const audit = new AuditService();
  const idempotency = new IdempotencyService();
  const outbox = new OutboxService();
  const password = 'F0a-test-password-not-a-secret';

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
    const rateLimiter = new AuthRateLimiter(config);
    auth = new AuthService(db, config, audit, idempotency, outbox, rateLimiter);
    mfa = new MfaService(db, config, audit, idempotency, outbox, rateLimiter);
    access = new AccessPolicyService(db);
    iam = new IamAdministrationService(db, audit, idempotency, outbox);
    context = new ContextService(db, config, access, audit, idempotency, outbox);
    hostname = new HostnameResolutionService(db, config);
    hostnameAdmin = new HostnameAdministrationService(
      db,
      config,
      audit,
      idempotency,
      outbox,
      hostname,
    );
    const passwordHash = await hashPassword(
      password,
      config.password.pepper,
      config.password.pepperId,
    );
    await sql`
      INSERT INTO companies(id, code, name) VALUES (${TEST_IDS.company}, 'TEST', 'Test Tenant')
    `.execute(db);
    await sql`
      INSERT INTO users(id, company_id, username, password_hash, account_status, active, created_by)
      VALUES (${TEST_IDS.user}, ${TEST_IDS.company}, 'owner', ${passwordHash}, 'ACTIVE', true, ${TEST_IDS.user})
    `.execute(db);
    await sql`UPDATE companies SET created_by=${TEST_IDS.user}, updated_by=${TEST_IDS.user} WHERE id=${TEST_IDS.company}`.execute(
      db,
    );
    await sql`
      INSERT INTO branches(id, company_id, code, name, address_json, created_by)
      VALUES (${TEST_IDS.branch}, ${TEST_IDS.company}, 'B1', 'Branch One', '{}'::jsonb, ${TEST_IDS.user})
    `.execute(db);
    await sql`
      INSERT INTO warehouses(id, company_id, branch_id, code, name, address_json, created_by)
      VALUES (${TEST_IDS.warehouse}, ${TEST_IDS.company}, ${TEST_IDS.branch}, 'W1', 'Warehouse One', '{}'::jsonb, ${TEST_IDS.user})
    `.execute(db);
    await sql`
      INSERT INTO counters(id, company_id, branch_id, code, name, default_warehouse_id, created_by)
      VALUES (${TEST_IDS.counter}, ${TEST_IDS.company}, ${TEST_IDS.branch}, 'C1', 'Counter One', ${TEST_IDS.warehouse}, ${TEST_IDS.user})
    `.execute(db);
  }, 60_000);

  afterAll(async () => close());

  it('creates one login session, stores no returned secrets, rotates once, and detects reuse', async () => {
    const first = await auth.login(TEST_IDS.company, randomUUID(), '127.0.0.1', 'login-one', {
      username: 'owner',
      password,
      client_type: 'OPERATIONS_WEB',
      client_name: 'Integration test',
    });
    expect(first.status).toBe(200);
    expect(first.refreshToken).toBeTruthy();
    expect(first.csrfToken).toBeTruthy();
    const replay = await auth.login(TEST_IDS.company, randomUUID(), '127.0.0.1', 'login-one', {
      username: 'owner',
      password,
      client_type: 'OPERATIONS_WEB',
      client_name: 'Integration test',
    });
    expect(replay.data.session_id).toBe(first.data.session_id);
    const sessions = await sql<{
      count: number;
    }>`SELECT count(*)::int AS count FROM user_sessions`.execute(db);
    expect(sessions.rows[0]?.count).toBe(1);
    const persisted = await sql<{
      response: string;
    }>`SELECT response_json::text AS response FROM idempotency_keys WHERE scope='AUTH-01'`.execute(
      db,
    );
    expect(persisted.rows[0]?.response).not.toContain('access_token');
    expect(persisted.rows[0]?.response).not.toContain(first.refreshToken!);
    const rotated = await auth.refresh(
      replay.refreshToken!,
      replay.csrfToken!,
      'refresh-one',
      randomUUID(),
    );
    const retry = await auth.refresh(
      replay.refreshToken!,
      replay.csrfToken!,
      'refresh-one',
      randomUUID(),
    );
    expect(retry.refreshToken).toBe(rotated.refreshToken);
    const lineage = await sql<{
      count: number;
    }>`SELECT count(*)::int AS count FROM refresh_tokens`.execute(db);
    expect(lineage.rows[0]?.count).toBe(2);
    await expect(
      auth.refresh(replay.refreshToken!, replay.csrfToken!, 'refresh-reuse', randomUUID()),
    ).rejects.toMatchObject({ code: 'AUTH_REFRESH_REUSED' });
    const state = await sql<{ session_status: string; family_status: string }>`
      SELECT s.status AS session_status, f.status AS family_status
      FROM user_sessions s JOIN refresh_token_families f ON f.user_session_id=s.id
      WHERE s.id=${first.data.session_id}
    `.execute(db);
    expect(state.rows[0]).toMatchObject({
      session_status: 'COMPROMISED',
      family_status: 'COMPROMISED',
    });
    const securityEvidence = await sql<{ audits: number; events: number }>`
      SELECT (SELECT count(*)::int FROM audit_logs WHERE action='auth.refresh.reuse_detected') AS audits,
             (SELECT count(*)::int FROM outbox_events WHERE event_type='security.refresh_token.reuse_detected') AS events
    `.execute(db);
    expect(securityEvidence.rows[0]).toMatchObject({ audits: 1, events: 1 });
  }, 30_000);

  it('enforces explicit DENY and makes scope mutation, audit, outbox, and idempotency atomic', async () => {
    const allowRole = TEST_IDS.role;
    const denyRole = randomUUID();
    const permission = await sql<{
      id: string;
    }>`SELECT id FROM permissions WHERE code='audit.read'`.execute(db);
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES (${allowRole},${TEST_IDS.company},'ALLOW_AUDIT','Allow audit',${TEST_IDS.user})`.execute(
      db,
    );
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES (${denyRole},${TEST_IDS.company},'DENY_AUDIT','Deny audit',${TEST_IDS.user})`.execute(
      db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES (${TEST_IDS.company},${TEST_IDS.user},${allowRole},now(),${TEST_IDS.user})`.execute(
      db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES (${TEST_IDS.company},${TEST_IDS.user},${denyRole},now(),${TEST_IDS.user})`.execute(
      db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) VALUES (${TEST_IDS.company},${allowRole},${permission.rows[0]!.id},'ALLOW',${TEST_IDS.user})`.execute(
      db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) VALUES (${TEST_IDS.company},${denyRole},${permission.rows[0]!.id},'DENY',${TEST_IDS.user})`.execute(
      db,
    );
    const actor: ActorContext = {
      userId: TEST_IDS.user,
      companyId: TEST_IDS.company,
      sessionId: randomUUID(),
      securityEpoch: 1,
      requestId: randomUUID(),
    };
    expect(await access.hasPermission(actor, 'audit.read')).toBe(false);
    const assigned = await iam.assignScope(actor, TEST_IDS.user, 'scope-one', {
      scope_type: 'BRANCH',
      scope_id: TEST_IDS.branch,
      effect: 'ALLOW',
    });
    const replay = await iam.assignScope(actor, TEST_IDS.user, 'scope-one', {
      scope_type: 'BRANCH',
      scope_id: TEST_IDS.branch,
      effect: 'ALLOW',
    });
    expect(replay).toEqual(assigned);
    const counts = await sql<{ scopes: number; audits: number; events: number; keys: number }>`
      SELECT (SELECT count(*)::int FROM user_scopes WHERE user_id=${TEST_IDS.user}) AS scopes,
             (SELECT count(*)::int FROM audit_logs WHERE action='iam.user_scope.assigned') AS audits,
             (SELECT count(*)::int FROM outbox_events WHERE event_type='iam.user_scope.assigned') AS events,
             (SELECT count(*)::int FROM idempotency_keys WHERE scope='IAM-06') AS keys
    `.execute(db);
    expect(counts.rows[0]).toMatchObject({ scopes: 1, audits: 1, events: 1, keys: 1 });
    await expect(
      iam.assignScope(actor, TEST_IDS.user, 'scope-one', {
        scope_type: 'WAREHOUSE',
        scope_id: TEST_IDS.warehouse,
        effect: 'ALLOW',
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });

  it('rejects denied and stale context selections without partial mutation', async () => {
    const sessionId = randomUUID();
    await sql`
      INSERT INTO user_sessions(id,company_id,user_id,client_type,auth_time,last_seen_at,idle_expires_at,absolute_expires_at,csrf_token_hash,created_by)
      VALUES (${sessionId},${TEST_IDS.company},${TEST_IDS.user},'OPERATIONS_WEB',now(),now(),now()+interval '1 hour',now()+interval '1 day',repeat('c',64),${TEST_IDS.user})
    `.execute(db);
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES (${TEST_IDS.company},${TEST_IDS.user},'WAREHOUSE',${TEST_IDS.warehouse},'DENY',${TEST_IDS.user})`.execute(
      db,
    );
    const actor: ActorContext = {
      userId: TEST_IDS.user,
      companyId: TEST_IDS.company,
      sessionId,
      securityEpoch: 1,
      requestId: randomUUID(),
    };
    await expect(
      context.select(actor, 'ctx-deny', 1, {
        company_id: TEST_IDS.company,
        branch_id: TEST_IDS.branch,
        warehouse_id: TEST_IDS.warehouse,
      }),
    ).rejects.toMatchObject({ code: 'AUTH_CONTEXT_INVALID' });
    await expect(
      context.select(actor, 'ctx-stale', 9, {
        company_id: TEST_IDS.company,
        branch_id: TEST_IDS.branch,
      }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    const row = await sql<{
      version_no: number;
      selected_branch_id: string | null;
    }>`SELECT version_no,selected_branch_id FROM user_sessions WHERE id=${sessionId}`.execute(db);
    expect(row.rows[0]).toMatchObject({ version_no: 1, selected_branch_id: null });
  });

  it('resolves only exact verified environment-safe hostnames and rejects spoofed proxy headers', async () => {
    const id = randomUUID();
    await sql`
      INSERT INTO company_hostnames(id,company_id,hostname,site_type,hostname_type,verification_status,is_primary,verification_method,verified_at,verified_by,created_by)
      VALUES (${id},${TEST_IDS.company},'ops.test','OPERATIONS','PRIMARY','VERIFIED',true,'STAGING_SYSTEM',now(),${TEST_IDS.user},${TEST_IDS.user})
    `.execute(db);
    expect((await hostname.resolve('OPS.TEST.', 'OPERATIONS')).company_id).toBe(TEST_IDS.company);
    await expect(hostname.resolve('ops.test:443', 'OPERATIONS')).rejects.toMatchObject({
      code: 'PUBLIC_SITE_NOT_FOUND',
    });
    await expect(hostname.resolve('unknown.test', 'OPERATIONS')).rejects.toMatchObject({
      code: 'PUBLIC_SITE_NOT_FOUND',
    });
    await expect(hostname.resolve('ops.test', 'PUBLIC')).rejects.toMatchObject({
      code: 'PUBLIC_SITE_NOT_FOUND',
    });
    const spoofed = {
      socket: { remoteAddress: '203.0.113.10' },
      headers: { 'x-tbpsr-routed-host': 'ops.test' },
    } as unknown as FastifyRequest;
    await expect(hostname.fromTrustedRequest(spoofed, 'OPERATIONS')).rejects.toMatchObject({
      code: 'PUBLIC_SITE_NOT_FOUND',
    });
  });

  it('invalidates hostname cache across create, verify, and revoke control-plane mutations', async () => {
    const actor: ActorContext = {
      userId: TEST_IDS.user,
      companyId: TEST_IDS.company,
      sessionId: randomUUID(),
      securityEpoch: 1,
      requestId: randomUUID(),
    };
    await expect(hostname.resolve('public.test', 'PUBLIC')).rejects.toMatchObject({
      code: 'PUBLIC_SITE_NOT_FOUND',
    });
    const created = await hostnameAdmin.create(actor, 'host-create', {
      hostname: 'public.test',
      site_type: 'PUBLIC',
      hostname_type: 'PRIMARY',
      verification_method: 'STAGING_SYSTEM',
    });
    await expect(hostname.resolve('public.test', 'PUBLIC')).rejects.toMatchObject({
      code: 'PUBLIC_SITE_NOT_FOUND',
    });
    const createdId = stringValue(created.id, 'hostname id');
    const verificationToken = stringValue(
      created.verification_token,
      'hostname verification token',
    );
    const verified = await hostnameAdmin.verify(
      actor,
      'host-verify',
      createdId,
      1,
      verificationToken,
    );
    expect(verified.verification_status).toBe('VERIFIED');
    await expect(
      hostnameAdmin.verify(actor, 'host-verify', createdId, 1, `${verificationToken}changed`),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect((await hostname.resolve('public.test', 'PUBLIC')).company_id).toBe(TEST_IDS.company);
    await hostnameAdmin.revoke(actor, 'host-revoke', createdId, 2, 'OWNER_REQUEST');
    await expect(
      hostnameAdmin.revoke(actor, 'host-revoke', createdId, 2, 'DIFFERENT_REASON'),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await expect(hostname.resolve('public.test', 'PUBLIC')).rejects.toMatchObject({
      code: 'PUBLIC_SITE_NOT_FOUND',
    });
    const evidence = await sql<{ audits: number; events: number }>`
      SELECT (SELECT count(*)::int FROM audit_logs WHERE entity_id=${createdId}) AS audits,
             (SELECT count(*)::int FROM outbox_events WHERE aggregate_id=${createdId}) AS events
    `.execute(db);
    expect(evidence.rows[0]).toMatchObject({ audits: 3, events: 3 });
  });

  it('fails closed without partial effects when production hostname verification is unavailable', async () => {
    const actor: ActorContext = {
      userId: TEST_IDS.user,
      companyId: TEST_IDS.company,
      sessionId: randomUUID(),
      securityEpoch: 1,
      requestId: randomUUID(),
    };
    const created = await hostnameAdmin.create(actor, 'host-dependency-create', {
      hostname: 'dependency.test',
      site_type: 'PUBLIC',
      hostname_type: 'PRIMARY',
      verification_method: 'STAGING_SYSTEM',
    });
    const id = stringValue(created.id, 'dependency hostname id');
    const token = stringValue(created.verification_token, 'dependency hostname token');
    const productionAdmin = new HostnameAdministrationService(
      db,
      { ...config, appEnv: 'production' },
      audit,
      idempotency,
      outbox,
      hostname,
    );
    await expect(
      productionAdmin.verify(actor, 'host-dependency-verify', id, 1, token),
    ).rejects.toMatchObject({ status: 503, code: 'DEPENDENCY_UNAVAILABLE', retryable: true });
    const state = await sql<{
      verification_status: string;
      version_no: number;
      idempotency_rows: number;
    }>`
      SELECT verification_status, version_no,
        (SELECT count(*)::int FROM idempotency_keys WHERE key_value='host-dependency-verify') AS idempotency_rows
      FROM company_hostnames WHERE id=${id}
    `.execute(db);
    expect(state.rows[0]).toMatchObject({
      verification_status: 'PENDING',
      version_no: 1,
      idempotency_rows: 0,
    });
  });

  it('enrolls TOTP with one-time recovery disclosure and persists failed challenge attempts', async () => {
    const login = await auth.login(TEST_IDS.company, randomUUID(), '127.0.0.2', 'mfa-login', {
      username: 'owner',
      password,
      client_type: 'OPERATIONS_WEB',
      client_name: 'MFA test',
    });
    const actor = await auth.validateAccessToken(
      stringValue(login.data.access_token, 'access token'),
      randomUUID(),
    );
    const enrolled = await mfa.enrollTotp(actor, 'mfa-enroll', 'Integration test');
    const input = {
      factor_id: stringValue(enrolled.factor_id, 'factor id'),
      challenge_id: stringValue(enrolled.challenge_id, 'challenge id'),
      challenge_token: stringValue(enrolled.challenge_token, 'challenge token'),
      code: '000000',
      expected_version: 1,
    };
    await expect(mfa.confirmTotp(actor, 'mfa-invalid', input)).rejects.toMatchObject({
      code: 'AUTH_MFA_INVALID',
    });
    const failed = await sql<{
      attempt_count: number;
      status: string;
    }>`SELECT attempt_count,status FROM auth_challenges WHERE id=${input.challenge_id}`.execute(db);
    expect(failed.rows[0]).toMatchObject({ attempt_count: 1, status: 'PENDING' });
    const secret = stringValue(enrolled.secret, 'TOTP secret');
    const confirmed = await mfa.confirmTotp(actor, 'mfa-confirm', {
      ...input,
      code: totpCode(secret),
    });
    expect(confirmed.recovery_codes).toHaveLength(10);
    const replay = await mfa.confirmTotp(actor, 'mfa-confirm', {
      ...input,
      code: totpCode(secret),
    });
    expect(replay).toMatchObject({ recovery_codes: [], already_issued: true });
    const persisted = await sql<{ response: string; codes: number }>`
      SELECT (SELECT response_json::text FROM idempotency_keys WHERE scope='AUTH-09') AS response,
             (SELECT count(*)::int FROM user_mfa_recovery_codes WHERE user_mfa_factor_id=${input.factor_id}) AS codes
    `.execute(db);
    expect(persisted.rows[0]?.response).not.toContain('recovery_codes');
    expect(persisted.rows[0]?.codes).toBe(10);

    const recoveryCode = stringArray(confirmed.recovery_codes, 'recovery codes')[0]!;
    const challenged = await auth.login(
      TEST_IDS.company,
      randomUUID(),
      '127.0.0.3',
      'mfa-login-recovery',
      {
        username: 'owner',
        password,
        client_type: 'OPERATIONS_WEB',
        client_name: 'Recovery test',
      },
    );
    expect(challenged.status).toBe(202);
    const recovered = await auth.verifyMfa(TEST_IDS.company, randomUUID(), 'mfa-recovery-verify', {
      challenge_id: stringValue(challenged.data.challenge_id, 'login challenge id'),
      challenge_token: stringValue(challenged.data.challenge_token, 'login challenge token'),
      method: 'RECOVERY',
      code: recoveryCode,
    });
    expect(recovered.data.mfa_level).toBe('RECOVERY');
    const secondChallenge = await auth.login(
      TEST_IDS.company,
      randomUUID(),
      '127.0.0.4',
      'mfa-login-recovery-reuse',
      {
        username: 'owner',
        password,
        client_type: 'OPERATIONS_WEB',
        client_name: 'Recovery reuse test',
      },
    );
    await expect(
      auth.verifyMfa(TEST_IDS.company, randomUUID(), 'mfa-recovery-reuse', {
        challenge_id: stringValue(secondChallenge.data.challenge_id, 'second login challenge id'),
        challenge_token: stringValue(
          secondChallenge.data.challenge_token,
          'second login challenge token',
        ),
        method: 'RECOVERY',
        code: recoveryCode,
      }),
    ).rejects.toMatchObject({ code: 'AUTH_MFA_INVALID' });
    const recoveryActor = await auth.validateAccessToken(
      stringValue(recovered.data.access_token, 'recovery access token'),
      randomUUID(),
    );
    if (!recovered.refreshToken || !recovered.csrfToken)
      throw new Error('Recovery login did not issue browser secrets');
    const logoutInput = {
      actor: recoveryActor,
      refreshToken: recovered.refreshToken,
      idempotencyKey: 'logout-recovery-session',
      requestId: randomUUID(),
    };
    await auth.logout(logoutInput);
    await auth.logout(logoutInput);
    await expect(
      auth.refresh(
        recovered.refreshToken,
        recovered.csrfToken,
        'refresh-after-logout',
        randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'AUTH_SESSION_REVOKED' });
  }, 30_000);

  it('cancels an MFA enrollment challenge at the locked maximum attempt count', async () => {
    const sessionId = randomUUID();
    const userId = randomUUID();
    await sql`
      INSERT INTO users(id, company_id, username, account_status, active, created_by)
      VALUES (${userId}, ${TEST_IDS.company}, 'mfa-attempt-user', 'ACTIVE', true, ${TEST_IDS.user})
    `.execute(db);
    await sql`
      INSERT INTO user_sessions(
        id, company_id, user_id, client_type, auth_time, last_seen_at,
        idle_expires_at, absolute_expires_at, csrf_token_hash, created_by
      ) VALUES (
        ${sessionId}, ${TEST_IDS.company}, ${userId}, 'OPERATIONS_WEB', now(), now(),
        now()+interval '1 hour', now()+interval '1 day', repeat('d',64), ${TEST_IDS.user}
      )
    `.execute(db);
    const actor: ActorContext = {
      userId,
      companyId: TEST_IDS.company,
      sessionId,
      securityEpoch: 1,
      requestId: randomUUID(),
    };
    const enrolled = await mfa.enrollTotp(actor, 'mfa-limit-enroll', 'Attempt limit test');
    const input = {
      factor_id: stringValue(enrolled.factor_id, 'factor id'),
      challenge_id: stringValue(enrolled.challenge_id, 'challenge id'),
      challenge_token: stringValue(enrolled.challenge_token, 'challenge token'),
      code: '000000',
      expected_version: 1,
    };
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await expect(
        mfa.confirmTotp(actor, `mfa-limit-invalid-${attempt}`, input),
      ).rejects.toMatchObject({ code: 'AUTH_MFA_INVALID' });
    }
    const challenge = await sql<{ attempt_count: number; status: string }>`
      SELECT attempt_count,status FROM auth_challenges WHERE id=${input.challenge_id}
    `.execute(db);
    expect(challenge.rows[0]).toMatchObject({ attempt_count: 5, status: 'CANCELLED' });
    await expect(
      mfa.confirmTotp(actor, 'mfa-limit-after-cancel', {
        ...input,
        code: totpCode(stringValue(enrolled.secret, 'secret')),
      }),
    ).rejects.toMatchObject({ code: 'AUTH_CHALLENGE_EXPIRED' });
  });

  it('uses stable non-enumerating application errors', () => {
    const error = new AppError(403, 'SCOPE_FORBIDDEN', 'Resource is outside the effective scope');
    expect(error).toMatchObject({ status: 403, code: 'SCOPE_FORBIDDEN', retryable: false });
  });

  it('redacts sensitive audit payload keys while retaining non-sensitive evidence', async () => {
    const requestId = randomUUID();
    await db.transaction().execute(async (trx) => {
      await audit.append(trx, {
        companyId: TEST_IDS.company,
        actorUserId: TEST_IDS.user,
        actorType: 'USER',
        action: 'security.redaction.test',
        entityType: 'user_session',
        entityId: randomUUID(),
        requestId,
        before: {
          password: 'must-not-appear',
          nested: { refresh_token: 'also-secret' },
          safe: 'retained',
        },
      });
    });
    const row = await sql<{ before_json: string }>`
      SELECT before_json::text AS before_json FROM audit_logs WHERE request_id=${requestId}
    `.execute(db);
    expect(row.rows[0]?.before_json).toContain('retained');
    expect(row.rows[0]?.before_json).toContain('[REDACTED]');
    expect(row.rows[0]?.before_json).not.toContain('must-not-appear');
    expect(row.rows[0]?.before_json).not.toContain('also-secret');
  });
});
