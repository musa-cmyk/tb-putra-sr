import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadServerConfig } from '../src/index.js';

const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const base = {
  NODE_ENV: 'test',
  APP_ENV: 'test',
  DATABASE_URL: 'postgresql://test:test@127.0.0.1:5432/test',
  API_ALLOWED_ORIGINS: 'https://ops.test',
  TRUSTED_PROXY_CIDRS: '127.0.0.1/32',
  JWT_ISSUER: 'https://api.test',
  JWT_AUDIENCE: 'tbpsr-test',
  JWT_PRIVATE_KEY_PEM: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  JWT_PUBLIC_KEY_PEM: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  TOKEN_HMAC_KEY_ID: 'test-hmac-v1',
  TOKEN_HMAC_KEY_BASE64: randomBytes(32).toString('base64'),
  ENCRYPTION_KEY_ID: 'test-envelope-v1',
  ENCRYPTION_KEY_BASE64: randomBytes(32).toString('base64'),
  PASSWORD_PEPPER_ID: 'test-pepper-v1',
  PASSWORD_PEPPER: 'test-only-pepper-with-32-characters',
} satisfies NodeJS.ProcessEnv;

describe('server configuration boundaries', () => {
  it('uses the approved development/test auth defaults', () => {
    const config = loadServerConfig(base);
    expect(config.workerHealthPort).toBe(4001);
    expect(config.outboxHealthPort).toBe(4002);
    expect(config.jwt.accessTtlSeconds).toBe(600);
    expect(config.auth.sessionIdleSeconds).toBe(43_200);
    expect(config.auth.sessionAbsoluteSeconds).toBe(604_800);
    expect(config.auth.challengeTtlSeconds).toBe(300);
    expect(config.auth.retryRecoverySeconds).toBe(30);
    expect(config.auth.clockSkewSeconds).toBe(60);
    expect(config.auth.mfaMaxAttempts).toBe(5);
    expect(config.auth.recentAuthSeconds).toBe(900);
    expect(config.auth.rateLimits).toEqual({
      loginUserFailures: 5,
      loginSourceAttempts: 30,
      loginWindowSeconds: 900,
      refreshAttempts: 10,
      refreshWindowSeconds: 60,
      mfaAttempts: 10,
      mfaWindowSeconds: 900,
      sensitiveAttempts: 5,
      sensitiveWindowSeconds: 3_600,
    });
  });

  it('rejects a TTL beyond the locked access-token maximum', () => {
    expect(() => loadServerConfig({ ...base, AUTH_ACCESS_TTL_SECONDS: '901' })).toThrow();
  });

  it('rejects clock skew above the locked maximum', () => {
    expect(() => loadServerConfig({ ...base, AUTH_CLOCK_SKEW_SECONDS: '61' })).toThrow();
  });

  it('validates the dedicated worker health port independently from API_PORT', () => {
    expect(
      loadServerConfig({ ...base, API_PORT: '4000', WORKER_HEALTH_PORT: '4101' }),
    ).toMatchObject({ apiPort: 4000, workerHealthPort: 4101 });
    expect(() => loadServerConfig({ ...base, WORKER_HEALTH_PORT: '0' })).toThrow();
    expect(() => loadServerConfig({ ...base, WORKER_HEALTH_PORT: '65536' })).toThrow();
  });

  it('validates the dedicated outbox health port independently from other service ports', () => {
    expect(
      loadServerConfig({
        ...base,
        API_PORT: '4000',
        WORKER_HEALTH_PORT: '4101',
        OUTBOX_HEALTH_PORT: '4102',
      }),
    ).toMatchObject({ apiPort: 4000, workerHealthPort: 4101, outboxHealthPort: 4102 });
    expect(() => loadServerConfig({ ...base, OUTBOX_HEALTH_PORT: '0' })).toThrow();
    expect(() => loadServerConfig({ ...base, OUTBOX_HEALTH_PORT: '65536' })).toThrow();
    expect(() => loadServerConfig({ ...base, OUTBOX_HEALTH_PORT: '4000' })).toThrow();
    expect(() => loadServerConfig({ ...base, OUTBOX_HEALTH_PORT: '4001' })).toThrow();
  });
});
