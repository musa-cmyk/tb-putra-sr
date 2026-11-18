import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { ApiConfig } from '@tbpsr/config';
import type { Database } from '@tbpsr/database';
import { createTestDatabase, TEST_IDS } from '@tbpsr/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { AuthRateLimiter } from '../../src/modules/authentication/auth-rate-limiter.service.js';
import { AuthService } from '../../src/modules/authentication/auth.service.js';
import { PasswordChangeService } from '../../src/modules/authentication/password-change.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { UserPasswordService } from '../../src/modules/identity-access/user-password.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

// DEMO-B1 (Owner decision 2026-11-18): temporary password by an administrator, mandatory change
// at the next sign-in, anti-takeover guard, session revocation, idempotency and no secret leaks.

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const config = {
  nodeEnv: 'test',
  appEnv: 'test',
  databaseUrl: 'postgresql://test:test@localhost/test',
  databasePoolMax: 10,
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
  passwordReset: { codeTtlSeconds: 900, maxAttempts: 5 },
  auth: {
    sessionIdleSeconds: 43_200,
    sessionAbsoluteSeconds: 604_800,
    challengeTtlSeconds: 300,
    retryRecoverySeconds: 30,
    maxActiveSessions: 5,
    clockSkewSeconds: 60,
    mfaMaxAttempts: 5,
    recentAuthSeconds: 900,
    rateLimits: {
      loginUserFailures: 50,
      loginSourceAttempts: 300,
      loginWindowSeconds: 900,
      refreshAttempts: 10,
      refreshWindowSeconds: 60,
      mfaAttempts: 10,
      mfaWindowSeconds: 900,
      sensitiveAttempts: 5,
      sensitiveWindowSeconds: 3_600,
    },
  },
} as const satisfies ApiConfig;

const company = TEST_IDS.company;
const owner = TEST_IDS.user;
const hr = TEST_IDS.otherUser;
const cashier = randomUUID();
const helper = randomUUID();
const ownerRole = randomUUID();
const hrRole = randomUUID();
const cashierRole = randomUUID();
const temporary = 'Sementara-Kasir-2026';
const chosen = 'Pilihan Sendiri 2026!';

const actor = (userId: string): ActorContext => ({
  userId,
  companyId: company,
  sessionId: randomUUID(),
  securityEpoch: 1,
  requestId: randomUUID(),
});
const version = async (db: Database, id: string) =>
  Number(
    (await sql<{ v: number }>`SELECT version_no v FROM users WHERE id=${id}`.execute(db)).rows[0]!
      .v,
  );

describe('DEMO-B1 temporary password and required change', () => {
  let db: Database;
  let close: () => Promise<void>;
  let passwords: UserPasswordService;
  let change: PasswordChangeService;
  let auth: AuthService;
  const audit = new AuditService();
  const idempotency = new IdempotencyService();
  const outbox = new OutboxService();
  const login = (username: string, password: string) =>
    auth.login(company, randomUUID(), '127.0.0.1', randomUUID(), {
      username,
      password,
      client_type: 'OPERATIONS_WEB',
    });

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
    const limiter = new AuthRateLimiter(config);
    const access = new AccessPolicyService(db);
    passwords = new UserPasswordService(db, config, access, audit, idempotency, outbox);
    change = new PasswordChangeService(db, config, audit, idempotency, outbox, limiter);
    auth = new AuthService(db, config, audit, idempotency, outbox, limiter);
    await sql`INSERT INTO companies(id, code, name) VALUES (${company}, 'TEST', 'Test')`.execute(
      db,
    );
    for (const [id, username, status] of [
      [owner, 'owner', 'ACTIVE'],
      [hr, 'hr-admin', 'ACTIVE'],
      [cashier, 'kasir-baru', 'INVITED'],
      [helper, 'helper', 'INVITED'],
    ] as const)
      await sql`INSERT INTO users(id, company_id, username, account_status, active, created_by)
        VALUES (${id}, ${company}, ${username}, ${status}, true, ${owner})`.execute(db);
    const role = async (id: string, code: string, permissions: string) => {
      await sql`INSERT INTO roles(id,company_id,code,name,created_by)
        VALUES (${id},${company},${code},${code},${owner})`.execute(db);
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${company},${id},id,'ALLOW',${owner} FROM permissions
        WHERE code LIKE ${permissions}`.execute(db);
    };
    await role(ownerRole, 'OWNER_ALL', '%');
    await role(hrRole, 'HR', 'admin.user.%');
    await role(cashierRole, 'KASIR', 'sales.%');
    for (const [user, roleId] of [
      [owner, ownerRole],
      [hr, hrRole],
      [cashier, cashierRole],
    ] as const)
      await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
        VALUES (${company},${user},${roleId},now(),${owner})`.execute(db);
  }, 60_000);
  afterAll(async () => close());

  it('sets a temporary password once per key without exposing it', async () => {
    const key = randomUUID();
    const v = await version(db, cashier);
    const first = await passwords.setTemporaryPassword(actor(owner), key, cashier, v, temporary);
    const again = await passwords.setTemporaryPassword(actor(owner), key, cashier, v, temporary);
    expect(again).toEqual(first);
    expect(first).toMatchObject({ id: cashier, password_change_required: true, version_no: v + 1 });
    expect(JSON.stringify(first)).not.toMatch(/argon|tbpsr\$|Sementara/);
    const evidence = await sql<{ text: string }>`SELECT
        (SELECT string_agg(coalesce(before_json::text,'') || after_json::text, ' ') FROM audit_logs
          WHERE entity_id=${cashier}::uuid) || ' ' ||
        (SELECT string_agg(payload_json::text, ' ') FROM outbox_events WHERE aggregate_id=${cashier}::uuid)
        AS text`.execute(db);
    const actions = await sql<{ n: number }>`SELECT count(*)::int n FROM audit_logs
      WHERE entity_id=${cashier}::uuid AND action LIKE 'admin.user.%_password_set'`.execute(db);
    expect(actions.rows[0]!.n).toBe(1);
    expect(evidence.rows[0]!.text).not.toMatch(/argon|tbpsr\$|Sementara/);
  });

  it('never issues a session for the temporary password', async () => {
    await expect(login('kasir-baru', temporary)).rejects.toMatchObject({
      status: 403,
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
    await expect(login('kasir-baru', 'Salah-Sekali-2026')).rejects.toMatchObject({
      status: 401,
      code: 'AUTH_INVALID_CREDENTIALS',
    });
    const sessions = await sql<{ n: number }>`SELECT count(*)::int n FROM user_sessions
      WHERE user_id=${cashier}`.execute(db);
    expect(sessions.rows[0]!.n).toBe(0);
  });

  it('rejects wrong, weak and unchanged replacements with the same generic failure', async () => {
    const attempt = (current: string, next: string) =>
      change.changeRequired(company, randomUUID(), '127.0.0.1', randomUUID(), {
        username: 'kasir-baru',
        current_password: current,
        new_password: next,
      });
    await expect(attempt('Salah-Sekali-2026', chosen)).rejects.toMatchObject({ status: 401 });
    await expect(
      change.changeRequired(company, randomUUID(), '127.0.0.1', randomUUID(), {
        username: 'tidak-ada',
        current_password: temporary,
        new_password: chosen,
      }),
    ).rejects.toMatchObject({ status: 401, code: 'AUTH_INVALID_CREDENTIALS' });
    await expect(attempt(temporary, 'pendek')).rejects.toMatchObject({ status: 422 });
    await expect(attempt(temporary, 'kasir-baru-2026-oke')).rejects.toMatchObject({
      status: 422,
      fieldErrors: [expect.objectContaining({ code: 'CONTAINS_USERNAME' })],
    });
    await expect(attempt(temporary, temporary)).rejects.toMatchObject({
      status: 422,
      fieldErrors: [expect.objectContaining({ code: 'SAME_AS_TEMPORARY' })],
    });
  });

  it('activates the account with the chosen password; a retry replays', async () => {
    const key = randomUUID();
    const input = { username: 'kasir-baru', current_password: temporary, new_password: chosen };
    const done = await change.changeRequired(company, randomUUID(), '127.0.0.1', key, input);
    const retry = await change.changeRequired(company, randomUUID(), '127.0.0.1', key, input);
    expect(retry).toEqual(done);
    expect(done).toEqual({ password_changed: true, account_status: 'ACTIVE' });
    const row = (
      await sql<{
        account_status: string;
        password_change_required: boolean;
      }>`SELECT account_status, password_change_required FROM users WHERE id=${cashier}`.execute(db)
    ).rows[0]!;
    expect(row).toEqual({ account_status: 'ACTIVE', password_change_required: false });
    await expect(login('kasir-baru', temporary)).rejects.toMatchObject({ status: 401 });
    expect((await login('kasir-baru', chosen)).status).toBe(200);
  });

  it('resetting an active user signs out their sessions and requires another change', async () => {
    const v = await version(db, cashier);
    await passwords.setTemporaryPassword(
      actor(owner),
      randomUUID(),
      cashier,
      v,
      'Reset-Lupa-Sandi-7',
    );
    const active = await sql<{ n: number }>`SELECT count(*)::int n FROM user_sessions
      WHERE user_id=${cashier} AND status='ACTIVE'`.execute(db);
    expect(active.rows[0]!.n).toBe(0);
    await expect(login('kasir-baru', chosen)).rejects.toMatchObject({ status: 401 });
    await expect(login('kasir-baru', 'Reset-Lupa-Sandi-7')).rejects.toMatchObject({
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
  });

  it('a limited administrator cannot take over stronger accounts or their own', async () => {
    await expect(
      passwords.setTemporaryPassword(
        actor(hr),
        randomUUID(),
        owner,
        await version(db, owner),
        temporary,
      ),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      passwords.setTemporaryPassword(
        actor(hr),
        randomUUID(),
        cashier,
        await version(db, cashier),
        temporary,
      ),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      passwords.setTemporaryPassword(actor(hr), randomUUID(), hr, await version(db, hr), temporary),
    ).rejects.toMatchObject({ status: 409 });
    const ok = await passwords.setTemporaryPassword(
      actor(hr),
      randomUUID(),
      helper,
      await version(db, helper),
      temporary,
    );
    expect(ok).toMatchObject({ id: helper, password_change_required: true });
  });

  it('refuses stale versions, deactivated users and weak temporary passwords', async () => {
    const v = await version(db, helper);
    await expect(
      passwords.setTemporaryPassword(actor(owner), randomUUID(), helper, v - 1, temporary),
    ).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    await expect(
      passwords.setTemporaryPassword(actor(owner), randomUUID(), helper, v, 'helper-pendek'),
    ).rejects.toMatchObject({ status: 422 });
    await sql`UPDATE users SET active=false, account_status='INACTIVE' WHERE id=${helper}`.execute(
      db,
    );
    await expect(
      passwords.setTemporaryPassword(
        actor(owner),
        randomUUID(),
        helper,
        await version(db, helper),
        temporary,
      ),
    ).rejects.toMatchObject({ status: 409, code: 'STATE_CONFLICT' });
  });
});
