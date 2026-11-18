import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { ApiConfig } from '@tbpsr/config';
import type { Database } from '@tbpsr/database';
import { hashPassword } from '@tbpsr/security';
import { createTestDatabase, TEST_IDS } from '@tbpsr/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { AuthRateLimiter } from '../../src/modules/authentication/auth-rate-limiter.service.js';
import { AuthService } from '../../src/modules/authentication/auth.service.js';
import {
  passwordResetText,
  type PasswordResetMail,
  type PasswordResetMailer,
} from '../../src/modules/authentication/password-reset-mailer.js';
import { PasswordResetService } from '../../src/modules/authentication/password-reset.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

// PWD-02 (Owner decision 2026-11-18): forgot password with an emailed 6-digit code.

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
const kasir = TEST_IDS.user;
const baru = TEST_IDS.otherUser;
const tanpaEmail = randomUUID();
const chosen = 'Kata Sandi Baru 2026';

class FakeMailer implements PasswordResetMailer {
  sent: PasswordResetMail[] = [];
  private waiters: Array<(mail: PasswordResetMail) => void> = [];
  send(mail: PasswordResetMail) {
    this.sent.push(mail);
    this.waiters.shift()?.(mail);
    return Promise.resolve();
  }
  next() {
    return new Promise<PasswordResetMail>((resolve) => this.waiters.push(resolve));
  }
}

describe('PWD-02 forgot password by email code', () => {
  let db: Database;
  let close: () => Promise<void>;
  let resets: PasswordResetService;
  let auth: AuthService;
  const mailer = new FakeMailer();
  const audit = new AuditService();
  const idempotency = new IdempotencyService();
  const outbox = new OutboxService();
  const ask = (identifier: string) =>
    resets.request(company, randomUUID(), '127.0.0.1', randomUUID(), identifier);
  const reset = (identifier: string, code: string, password = chosen, key = randomUUID()) =>
    resets.reset(company, randomUUID(), '127.0.0.1', key, {
      identifier,
      code,
      new_password: password,
    });
  const status = async (userId: string) =>
    (
      await sql<{ status: string }>`SELECT status FROM password_reset_requests
        WHERE user_id=${userId} ORDER BY created_at DESC, status LIMIT 1`.execute(db)
    ).rows[0]?.status;

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
    const limiter = new AuthRateLimiter(config);
    resets = new PasswordResetService(db, config, audit, idempotency, outbox, limiter, mailer);
    auth = new AuthService(db, config, audit, idempotency, outbox, limiter);
    await sql`INSERT INTO companies(id, code, name) VALUES (${company}, 'TEST', 'Test')`.execute(
      db,
    );
    for (const [id, username, email, state] of [
      [kasir, 'kasir', 'kasir@toko.test', 'ACTIVE'],
      [baru, 'karyawan-baru', 'baru@toko.test', 'INVITED'],
      [tanpaEmail, 'gudang', null, 'ACTIVE'],
    ] as const)
      await sql`INSERT INTO users(id, company_id, username, email, account_status, active, created_by)
        VALUES (${id}, ${company}, ${username}, ${email}, ${state}, true, ${kasir})`.execute(db);
  }, 60_000);
  afterAll(async () => close());

  it('is unavailable without a configured mailer', async () => {
    const limiter = new AuthRateLimiter(config);
    const off = new PasswordResetService(db, config, audit, idempotency, outbox, limiter, null);
    await expect(
      off.request(company, randomUUID(), '127.0.0.1', randomUUID(), 'kasir'),
    ).rejects.toMatchObject({
      status: 503,
      code: 'DEPENDENCY_UNAVAILABLE',
    });
  });

  it('answers the same way for unknown, email-less and real accounts', async () => {
    const unknown = await ask('tidak-ada@toko.test');
    const noEmail = await ask('gudang');
    const arriving = mailer.next();
    const real = await ask('KASIR@toko.test');
    expect(noEmail).toEqual(unknown);
    expect(real).toEqual(unknown);
    const mail = await arriving;
    expect(mailer.sent).toHaveLength(1);
    expect(mail).toMatchObject({ to: 'kasir@toko.test', username: 'kasir', minutes: 15 });
    expect(mail.code).toMatch(/^\d{6}$/);
    const stored = await sql<{ text: string }>`SELECT code_hash AS text FROM password_reset_requests
      WHERE user_id=${kasir}`.execute(db);
    expect(stored.rows[0]!.text).not.toContain(mail.code);
    const trail = await sql<{ text: string }>`SELECT string_agg(after_json::text, ' ') AS text
      FROM audit_logs WHERE action LIKE 'auth.password_reset.%'`.execute(db);
    expect(trail.rows[0]!.text).not.toContain(mail.code);
    expect(passwordResetText(mail).text).toContain(mail.code);
  });

  it('a new request supersedes the old code', async () => {
    const first = mailer.sent.at(-1)!;
    const arriving = mailer.next();
    await ask('kasir');
    const second = await arriving;
    await expect(
      reset('kasir', first.code === second.code ? '000000' : first.code),
    ).rejects.toMatchObject({
      status: 401,
      code: 'AUTH_RESET_INVALID',
    });
    const rows = await sql<{ status: string }>`SELECT status FROM password_reset_requests
      WHERE user_id=${kasir} ORDER BY created_at`.execute(db);
    expect(rows.rows.map((row) => row.status)).toEqual(['SUPERSEDED', 'PENDING']);
  });

  it('locks the code after too many wrong guesses', async () => {
    const real = mailer.sent.at(-1)!.code;
    const wrong = real === '111111' ? '222222' : '111111';
    for (let i = 0; i < 4; i += 1)
      await expect(reset('kasir', wrong)).rejects.toMatchObject({ status: 401 });
    expect(await status(kasir)).toBe('LOCKED');
    await expect(reset('kasir', real)).rejects.toMatchObject({ status: 401 });
  });

  it('keeps the code for a weak password, then resets, signs out and replays', async () => {
    const arriving = mailer.next();
    await ask('kasir');
    const { code } = await arriving;
    await expect(reset('kasir', code, 'kasir-123456789')).rejects.toMatchObject({ status: 422 });
    expect(await status(kasir)).toBe('PENDING');
    await sql`UPDATE users SET password_hash=${await hashPassword(
      'Lama Sekali 2025',
      config.password.pepper,
      config.password.pepperId,
    )} WHERE id=${kasir}`.execute(db);
    const before = await auth.login(company, randomUUID(), '127.0.0.8', randomUUID(), {
      username: 'kasir',
      password: 'Lama Sekali 2025',
      client_type: 'OPERATIONS_WEB',
    });
    expect(before.status).toBe(200);
    const key = randomUUID();
    const done = await reset('kasir', code, chosen, key);
    expect(await reset('kasir', code, chosen, key)).toEqual(done);
    expect(done).toEqual({ password_changed: true });
    expect(await status(kasir)).toBe('USED');
    const active = await sql<{ n: number }>`SELECT count(*)::int n FROM user_sessions
      WHERE user_id=${kasir} AND status='ACTIVE'`.execute(db);
    expect(active.rows[0]!.n).toBe(0);
    const signedIn = await auth.login(company, randomUUID(), '127.0.0.9', randomUUID(), {
      username: 'kasir',
      password: chosen,
      client_type: 'OPERATIONS_WEB',
    });
    expect(signedIn.status).toBe(200);
    await expect(reset('kasir', code)).rejects.toMatchObject({ status: 401 });
  });

  it('expired codes fail and an invited account with email can activate itself', async () => {
    let arriving = mailer.next();
    await ask('baru@toko.test');
    let mail = await arriving;
    await sql`UPDATE password_reset_requests SET expires_at=now() - interval '1 minute'
      WHERE user_id=${baru} AND status='PENDING'`.execute(db);
    await expect(reset('karyawan-baru', mail.code)).rejects.toMatchObject({ status: 401 });
    expect(await status(baru)).toBe('EXPIRED');
    arriving = mailer.next();
    await ask('karyawan-baru');
    mail = await arriving;
    await reset('karyawan-baru', mail.code);
    const row = await sql<{ account_status: string }>`SELECT account_status FROM users
      WHERE id=${baru}`.execute(db);
    expect(row.rows[0]!.account_status).toBe('ACTIVE');
  });
});
