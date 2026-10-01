import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  loadApiConfig,
  loadOperationsBootstrapConfig,
  loadOperationsWebConfig,
  loadOutboxDispatcherConfig,
  loadTenantBootstrapConfig,
  loadWorkerConfig,
} from '../src/index.js';

const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const databaseEnvironment = {
  NODE_ENV: 'test',
  APP_ENV: 'test',
  DATABASE_URL: 'postgresql://test:test@127.0.0.1:5432/test',
} satisfies NodeJS.ProcessEnv;
const apiEnvironment = {
  ...databaseEnvironment,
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

describe('per-process configuration boundaries', () => {
  it('keeps the approved API security defaults and requires API secrets', () => {
    const config = loadApiConfig(apiEnvironment);
    expect(config.apiPort).toBe(4000);
    expect(config.databasePoolMax).toBe(10);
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

    for (const requiredSecurityValue of [
      'JWT_PRIVATE_KEY_PEM',
      'JWT_PUBLIC_KEY_PEM',
      'TOKEN_HMAC_KEY_ID',
      'TOKEN_HMAC_KEY_BASE64',
      'ENCRYPTION_KEY_ID',
      'ENCRYPTION_KEY_BASE64',
      'PASSWORD_PEPPER_ID',
      'PASSWORD_PEPPER',
    ] as const) {
      expect(() =>
        loadApiConfig({ ...apiEnvironment, [requiredSecurityValue]: undefined }),
      ).toThrow();
    }
  });

  it('loads worker configuration without unrelated API secrets', () => {
    expect(
      loadWorkerConfig({
        ...databaseEnvironment,
        WORKER_HEALTH_PORT: '4101',
        MAINTENANCE_INTERVAL_MS: '15000',
      }),
    ).toEqual({
      nodeEnv: 'test',
      appEnv: 'test',
      databaseUrl: databaseEnvironment.DATABASE_URL,
      databasePoolMax: 10,
      healthPort: 4101,
      maintenanceIntervalMs: 15_000,
    });
  });

  it('loads dispatcher configuration without unrelated API secrets', () => {
    expect(
      loadOutboxDispatcherConfig({
        ...databaseEnvironment,
        OUTBOX_HEALTH_PORT: '4102',
        OUTBOX_POLL_INTERVAL_MS: '2500',
      }),
    ).toEqual({
      nodeEnv: 'test',
      appEnv: 'test',
      databaseUrl: databaseEnvironment.DATABASE_URL,
      databasePoolMax: 10,
      healthPort: 4102,
      pollIntervalMs: 2_500,
      sink: { mode: 'LOG' },
    });
  });

  it('requires durable Pub/Sub delivery in production and exact Pub/Sub configuration', () => {
    const productionEnvironment = {
      ...databaseEnvironment,
      NODE_ENV: 'production',
      APP_ENV: 'production',
      DATABASE_URL: 'postgresql://runtime:password@private-db.internal:5432/tbpsr',
    } satisfies NodeJS.ProcessEnv;

    expect(() => loadOutboxDispatcherConfig(productionEnvironment)).toThrow();
    expect(() =>
      loadOutboxDispatcherConfig({
        ...databaseEnvironment,
        APP_ENV: 'staging',
        OUTBOX_SINK_MODE: 'PUBSUB',
      }),
    ).toThrow();
    expect(() =>
      loadOutboxDispatcherConfig({
        ...databaseEnvironment,
        APP_ENV: 'staging',
        OUTBOX_SINK_MODE: 'PUBSUB',
        OUTBOX_PUBSUB_TOPIC: 'domain-events',
      }),
    ).toThrow();

    expect(
      loadOutboxDispatcherConfig({
        ...productionEnvironment,
        OUTBOX_SINK_MODE: 'PUBSUB',
        OUTBOX_PUBSUB_TOPIC: 'projects/tbpsr-staging/topics/tbpsr-domain-events',
      }).sink,
    ).toEqual({
      mode: 'PUBSUB',
      topic: 'projects/tbpsr-staging/topics/tbpsr-domain-events',
    });
  });

  it('accepts the synthetic local emulator only in local PUBSUB mode without cloud credentials', () => {
    const local = {
      ...databaseEnvironment,
      APP_ENV: 'development',
      OUTBOX_SINK_MODE: 'PUBSUB',
      PUBSUB_EMULATOR_HOST: 'pubsub-emulator:8085',
      PUBSUB_PROJECT_ID: 'tbpsr-local',
      OUTBOX_PUBSUB_TOPIC: 'projects/tbpsr-local/topics/tbpsr-local-domain-events',
    } satisfies NodeJS.ProcessEnv;

    expect(loadOutboxDispatcherConfig(local).sink).toEqual({
      mode: 'PUBSUB',
      topic: local.OUTBOX_PUBSUB_TOPIC,
    });
    expect(() => loadOutboxDispatcherConfig({ ...local, APP_ENV: 'staging' })).toThrow();
    expect(() => loadOutboxDispatcherConfig({ ...local, APP_ENV: 'production' })).toThrow();
    expect(() => loadOutboxDispatcherConfig({ ...local, OUTBOX_SINK_MODE: 'LOG' })).toThrow();
    expect(() =>
      loadOutboxDispatcherConfig({ ...local, PUBSUB_PROJECT_ID: 'real-project' }),
    ).toThrow();
    expect(() =>
      loadOutboxDispatcherConfig({
        ...local,
        OUTBOX_PUBSUB_TOPIC: 'projects/real-project/topics/events',
      }),
    ).toThrow();
    expect(() =>
      loadOutboxDispatcherConfig({ ...local, GOOGLE_APPLICATION_CREDENTIALS: '/secret/key.json' }),
    ).toThrow();
  });

  it('limits bootstrap configuration to the values each command uses', () => {
    expect(
      loadTenantBootstrapConfig({
        ...databaseEnvironment,
        PASSWORD_PEPPER_ID: apiEnvironment.PASSWORD_PEPPER_ID,
        PASSWORD_PEPPER: apiEnvironment.PASSWORD_PEPPER,
      }),
    ).toEqual({
      nodeEnv: 'test',
      appEnv: 'test',
      databaseUrl: databaseEnvironment.DATABASE_URL,
      databasePoolMax: 10,
      password: {
        pepperId: apiEnvironment.PASSWORD_PEPPER_ID,
        pepper: apiEnvironment.PASSWORD_PEPPER,
      },
    });
    expect(loadOperationsBootstrapConfig(databaseEnvironment)).toEqual({
      nodeEnv: 'test',
      appEnv: 'test',
      databaseUrl: databaseEnvironment.DATABASE_URL,
      databasePoolMax: 10,
    });
  });

  it('preserves API security limits', () => {
    expect(() => loadApiConfig({ ...apiEnvironment, AUTH_ACCESS_TTL_SECONDS: '901' })).toThrow();
    expect(() => loadApiConfig({ ...apiEnvironment, AUTH_CLOCK_SKEW_SECONDS: '61' })).toThrow();
    expect(() =>
      loadApiConfig({
        ...apiEnvironment,
        AUTH_SESSION_IDLE_SECONDS: '604801',
        AUTH_SESSION_ABSOLUTE_SECONDS: '604800',
      }),
    ).toThrow();
  });

  it('validates each process port and interval independently', () => {
    expect(() => loadApiConfig({ ...apiEnvironment, API_PORT: '0' })).toThrow();
    expect(() => loadWorkerConfig({ ...databaseEnvironment, DB_POOL_MAX: '0' })).toThrow();
    expect(() =>
      loadWorkerConfig({ ...databaseEnvironment, WORKER_HEALTH_PORT: '65536' }),
    ).toThrow();
    expect(() =>
      loadWorkerConfig({ ...databaseEnvironment, MAINTENANCE_INTERVAL_MS: '0' }),
    ).toThrow();
    expect(() =>
      loadOutboxDispatcherConfig({ ...databaseEnvironment, OUTBOX_HEALTH_PORT: '0' }),
    ).toThrow();
    expect(() =>
      loadOutboxDispatcherConfig({ ...databaseEnvironment, OUTBOX_POLL_INTERVAL_MS: 'invalid' }),
    ).toThrow();
  });

  it('preserves the optional outbox health-port collision guard', () => {
    expect(() =>
      loadOutboxDispatcherConfig({
        ...databaseEnvironment,
        API_PORT: '4000',
        OUTBOX_HEALTH_PORT: '4000',
      }),
    ).toThrow();
    expect(() =>
      loadOutboxDispatcherConfig({
        ...databaseEnvironment,
        WORKER_HEALTH_PORT: '4001',
        OUTBOX_HEALTH_PORT: '4001',
      }),
    ).toThrow();
  });

  it('keeps production database validation fail closed for every database process', () => {
    const productionDatabase = {
      ...databaseEnvironment,
      NODE_ENV: 'production',
      APP_ENV: 'production',
      DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
    } satisfies NodeJS.ProcessEnv;
    expect(() => loadWorkerConfig(productionDatabase)).toThrow();
    expect(() => loadOutboxDispatcherConfig(productionDatabase)).toThrow();
    expect(() => loadOperationsBootstrapConfig(productionDatabase)).toThrow();
    expect(() =>
      loadTenantBootstrapConfig({
        ...productionDatabase,
        PASSWORD_PEPPER_ID: apiEnvironment.PASSWORD_PEPPER_ID,
        PASSWORD_PEPPER: apiEnvironment.PASSWORD_PEPPER,
      }),
    ).toThrow();
  });

  it('supports direct operations-web proxying without Google credentials or an audience', () => {
    expect(loadOperationsWebConfig({ INTERNAL_API_BASE: 'http://127.0.0.1:4000' })).toEqual({
      internalApiBase: 'http://127.0.0.1:4000',
      apiAuthentication: { mode: 'DIRECT' },
    });
  });

  it('requires an explicit audience when Cloud Run authentication is enabled', () => {
    expect(() =>
      loadOperationsWebConfig({
        INTERNAL_API_BASE: 'https://private-api.run.app',
        OPERATIONS_API_AUTH_MODE: 'CLOUD_RUN',
      }),
    ).toThrow();
    expect(
      loadOperationsWebConfig({
        INTERNAL_API_BASE: 'https://private-api.run.app',
        OPERATIONS_API_AUTH_MODE: 'CLOUD_RUN',
        OPERATIONS_API_ID_TOKEN_AUDIENCE: 'https://api-audience.run.app',
      }),
    ).toEqual({
      internalApiBase: 'https://private-api.run.app',
      apiAuthentication: {
        mode: 'CLOUD_RUN',
        audience: 'https://api-audience.run.app',
      },
    });
  });

  it('rejects invalid operations-web modes and API targets', () => {
    expect(() =>
      loadOperationsWebConfig({
        INTERNAL_API_BASE: 'file:///private-api',
      }),
    ).toThrow();
    expect(() =>
      loadOperationsWebConfig({
        INTERNAL_API_BASE: 'http://127.0.0.1:4000',
        OPERATIONS_API_AUTH_MODE: 'AUTOMATIC',
      }),
    ).toThrow();
  });
});
