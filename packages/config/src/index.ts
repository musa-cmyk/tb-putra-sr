import { z } from 'zod';

const positiveInt = z.coerce.number().int().positive();
const nonNegativeInt = z.coerce.number().int().nonnegative();
const port = z.coerce.number().int().min(1).max(65_535);
const nodeEnvironment = z.enum(['development', 'test', 'production']).default('development');
const applicationEnvironment = z
  .enum(['development', 'test', 'staging', 'production'])
  .default('development');
const databaseUrl = z
  .string()
  .url()
  .refine((value) => /^postgres(?:ql)?:\/\//.test(value), {
    message: 'must be a PostgreSQL URL',
  });
const base64Key = z.string().transform((value, context) => {
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length !== 32) {
    context.addIssue({ code: 'custom', message: 'must decode to exactly 32 bytes' });
    return z.NEVER;
  }
  return bytes;
});

const databaseRuntimeShape = {
  NODE_ENV: nodeEnvironment,
  APP_ENV: applicationEnvironment,
  DATABASE_URL: databaseUrl,
  DB_POOL_MAX: positiveInt.default(10),
} as const;

function rejectProductionLocalhostDatabase(
  value: { APP_ENV: 'development' | 'test' | 'staging' | 'production'; DATABASE_URL: string },
  context: z.RefinementCtx,
): void {
  if (value.APP_ENV === 'production' && value.DATABASE_URL.includes('localhost')) {
    context.addIssue({
      code: 'custom',
      path: ['DATABASE_URL'],
      message: 'production database cannot be localhost',
    });
  }
}

const apiEnvironmentSchema = z
  .object({
    ...databaseRuntimeShape,
    API_PORT: port.default(4000),
    API_ALLOWED_ORIGINS: z.string().min(1),
    TRUSTED_PROXY_CIDRS: z.string().min(1),
    TRUSTED_HOST_HEADER: z.literal('x-tbpsr-routed-host').default('x-tbpsr-routed-host'),
    JWT_ISSUER: z
      .string()
      .url()
      .refine((value) => value.startsWith('https://'), {
        message: 'must use HTTPS',
      }),
    JWT_AUDIENCE: z.string().min(1),
    JWT_PRIVATE_KEY_PEM: z.string().includes('PRIVATE KEY'),
    JWT_PUBLIC_KEY_PEM: z.string().includes('PUBLIC KEY'),
    TOKEN_HMAC_KEY_ID: z.string().min(1),
    TOKEN_HMAC_KEY_BASE64: base64Key,
    ENCRYPTION_KEY_ID: z.string().min(1),
    ENCRYPTION_KEY_BASE64: base64Key,
    PASSWORD_PEPPER_ID: z.string().min(1),
    PASSWORD_PEPPER: z.string().min(24),
    PUBLIC_HOST_POSITIVE_TTL_SECONDS: positiveInt.max(300).default(300),
    PUBLIC_HOST_NEGATIVE_TTL_SECONDS: positiveInt.max(60).default(60),
    AUTH_ACCESS_TTL_SECONDS: positiveInt.max(900).default(600),
    AUTH_SESSION_IDLE_SECONDS: positiveInt.default(43_200),
    AUTH_SESSION_ABSOLUTE_SECONDS: positiveInt.default(604_800),
    AUTH_CHALLENGE_TTL_SECONDS: positiveInt.max(600).default(300),
    AUTH_RETRY_RECOVERY_SECONDS: positiveInt.max(60).default(30),
    AUTH_MAX_ACTIVE_SESSIONS: positiveInt.default(5),
    AUTH_CLOCK_SKEW_SECONDS: nonNegativeInt.max(60).default(60),
    AUTH_MFA_MAX_ATTEMPTS: positiveInt.max(10).default(5),
    AUTH_RECENT_AUTH_SECONDS: positiveInt.max(3_600).default(900),
    AUTH_LOGIN_USER_FAILURE_LIMIT: positiveInt.default(5),
    AUTH_LOGIN_SOURCE_ATTEMPT_LIMIT: positiveInt.default(30),
    AUTH_LOGIN_WINDOW_SECONDS: positiveInt.default(900),
    AUTH_REFRESH_RATE_LIMIT: positiveInt.default(10),
    AUTH_REFRESH_RATE_WINDOW_SECONDS: positiveInt.default(60),
    AUTH_MFA_RATE_LIMIT: positiveInt.default(10),
    AUTH_MFA_RATE_WINDOW_SECONDS: positiveInt.default(900),
    AUTH_SENSITIVE_RATE_LIMIT: positiveInt.default(5),
    AUTH_SENSITIVE_RATE_WINDOW_SECONDS: positiveInt.default(3_600),
    // PWD-02 (Owner decision 2026-11-18): password-reset email over SMTP (Gmail app password).
    // All optional; without MAIL_SMTP_HOST the reset request answers "unavailable".
    MAIL_SMTP_HOST: z.string().trim().min(1).optional(),
    MAIL_SMTP_PORT: port.default(465),
    MAIL_SMTP_USER: z.string().trim().min(1).optional(),
    MAIL_SMTP_PASSWORD: z.string().min(1).optional(),
    MAIL_FROM: z.string().trim().email().optional(),
    MAIL_FROM_NAME: z.string().trim().min(1).max(80).default('TB Putra SR'),
    PASSWORD_RESET_CODE_TTL_SECONDS: positiveInt.min(300).max(3_600).default(900),
    PASSWORD_RESET_MAX_ATTEMPTS: positiveInt.max(10).default(5),
  })
  .superRefine((value, context) => {
    rejectProductionLocalhostDatabase(value, context);
    if (
      value.MAIL_SMTP_HOST &&
      (!value.MAIL_SMTP_USER || !value.MAIL_SMTP_PASSWORD || !value.MAIL_FROM)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['MAIL_SMTP_HOST'],
        message:
          'MAIL_SMTP_USER, MAIL_SMTP_PASSWORD and MAIL_FROM are required with MAIL_SMTP_HOST',
      });
    }
    if (value.AUTH_SESSION_IDLE_SECONDS > value.AUTH_SESSION_ABSOLUTE_SECONDS) {
      context.addIssue({
        code: 'custom',
        path: ['AUTH_SESSION_IDLE_SECONDS'],
        message: 'idle timeout cannot exceed absolute lifetime',
      });
    }
  });

const workerEnvironmentSchema = z
  .object({
    ...databaseRuntimeShape,
    WORKER_HEALTH_PORT: port.default(4001),
    MAINTENANCE_INTERVAL_MS: positiveInt.default(60_000),
  })
  .superRefine(rejectProductionLocalhostDatabase);

const outboxDispatcherEnvironmentSchema = z
  .object({
    ...databaseRuntimeShape,
    OUTBOX_HEALTH_PORT: port.default(4002),
    OUTBOX_POLL_INTERVAL_MS: positiveInt.default(1_000),
    OUTBOX_SINK_MODE: z.enum(['LOG', 'PUBSUB']).default('LOG'),
    PUBSUB_EMULATOR_HOST: z
      .string()
      .regex(/^(?:pubsub-emulator|localhost|127\.0\.0\.1):[1-9][0-9]{0,4}$/)
      .optional(),
    PUBSUB_PROJECT_ID: z.string().optional(),
    GOOGLE_APPLICATION_CREDENTIALS: z.string().optional(),
    OUTBOX_PUBSUB_TOPIC: z
      .string()
      .regex(
        /^projects\/[a-z][a-z0-9-]{4,28}[a-z0-9]\/topics\/[A-Za-z][A-Za-z0-9._~+%-]{2,254}$/,
        'must be a fully qualified Pub/Sub topic resource',
      )
      .optional(),
    API_PORT: port.optional(),
    WORKER_HEALTH_PORT: port.optional(),
  })
  .superRefine((value, context) => {
    rejectProductionLocalhostDatabase(value, context);
    if (value.APP_ENV === 'production' && value.OUTBOX_SINK_MODE === 'LOG') {
      context.addIssue({
        code: 'custom',
        path: ['OUTBOX_SINK_MODE'],
        message: 'production requires a durable outbox sink',
      });
    }
    if (value.OUTBOX_SINK_MODE === 'PUBSUB' && !value.OUTBOX_PUBSUB_TOPIC) {
      context.addIssue({
        code: 'custom',
        path: ['OUTBOX_PUBSUB_TOPIC'],
        message: 'is required when Pub/Sub outbox delivery is enabled',
      });
    }
    if (value.PUBSUB_EMULATOR_HOST) {
      if (
        !['development', 'test'].includes(value.APP_ENV) ||
        value.OUTBOX_SINK_MODE !== 'PUBSUB' ||
        value.PUBSUB_PROJECT_ID !== 'tbpsr-local' ||
        !value.OUTBOX_PUBSUB_TOPIC?.startsWith('projects/tbpsr-local/topics/') ||
        value.GOOGLE_APPLICATION_CREDENTIALS
      ) {
        context.addIssue({
          code: 'custom',
          path: ['PUBSUB_EMULATOR_HOST'],
          message: 'local emulator requires local Pub/Sub configuration without cloud credentials',
        });
      }
    }
    if (
      value.OUTBOX_HEALTH_PORT === value.API_PORT ||
      value.OUTBOX_HEALTH_PORT === value.WORKER_HEALTH_PORT
    ) {
      context.addIssue({
        code: 'custom',
        path: ['OUTBOX_HEALTH_PORT'],
        message: 'outbox health port must be separate from API and worker health ports',
      });
    }
  });

const tenantBootstrapEnvironmentSchema = z
  .object({
    ...databaseRuntimeShape,
    PASSWORD_PEPPER_ID: z.string().min(1),
    PASSWORD_PEPPER: z.string().min(24),
  })
  .superRefine(rejectProductionLocalhostDatabase);

const operationsBootstrapEnvironmentSchema = z
  .object(databaseRuntimeShape)
  .superRefine(rejectProductionLocalhostDatabase);

const operationsWebEnvironmentSchema = z
  .object({
    INTERNAL_API_BASE: z
      .string()
      .url()
      .refine((value) => /^https?:\/\//.test(value), {
        message: 'must be an HTTP(S) URL',
      })
      .optional(),
    // EMBEDDED (DEMO-ONLINE-2, demo only): the API runs inside this web process (Vercel demo).
    OPERATIONS_API_AUTH_MODE: z.enum(['DIRECT', 'CLOUD_RUN', 'EMBEDDED']).default('DIRECT'),
    OPERATIONS_API_ID_TOKEN_AUDIENCE: z.string().trim().min(1).max(2_048).optional(),
    APP_ENV: applicationEnvironment.optional(),
  })
  .superRefine((value, context) => {
    if (value.OPERATIONS_API_AUTH_MODE !== 'EMBEDDED' && !value.INTERNAL_API_BASE) {
      context.addIssue({
        code: 'custom',
        path: ['INTERNAL_API_BASE'],
        message: 'is required unless the API is embedded',
      });
    }
    if (value.OPERATIONS_API_AUTH_MODE === 'EMBEDDED' && value.APP_ENV !== 'staging') {
      context.addIssue({
        code: 'custom',
        path: ['OPERATIONS_API_AUTH_MODE'],
        message: 'EMBEDDED is allowed only for the staging demo',
      });
    }
    if (value.OPERATIONS_API_AUTH_MODE === 'CLOUD_RUN' && !value.OPERATIONS_API_ID_TOKEN_AUDIENCE) {
      context.addIssue({
        code: 'custom',
        path: ['OPERATIONS_API_ID_TOKEN_AUDIENCE'],
        message: 'is required when Cloud Run API authentication is enabled',
      });
    }
  });

export type ApiConfig = ReturnType<typeof loadApiConfig>;
export type WorkerConfig = ReturnType<typeof loadWorkerConfig>;
export type OutboxDispatcherConfig = ReturnType<typeof loadOutboxDispatcherConfig>;
export type TenantBootstrapConfig = ReturnType<typeof loadTenantBootstrapConfig>;
export type OperationsBootstrapConfig = ReturnType<typeof loadOperationsBootstrapConfig>;
export type OperationsWebConfig = ReturnType<typeof loadOperationsWebConfig>;

export function loadApiConfig(environment: NodeJS.ProcessEnv = process.env) {
  const value = apiEnvironmentSchema.parse(environment);
  return {
    nodeEnv: value.NODE_ENV,
    appEnv: value.APP_ENV,
    databaseUrl: value.DATABASE_URL,
    databasePoolMax: value.DB_POOL_MAX,
    apiPort: value.API_PORT,
    allowedOrigins: value.API_ALLOWED_ORIGINS.split(',').map((origin) => origin.trim()),
    trustedProxyCidrs: value.TRUSTED_PROXY_CIDRS.split(',').map((cidr) => cidr.trim()),
    trustedHostHeader: value.TRUSTED_HOST_HEADER,
    jwt: {
      issuer: value.JWT_ISSUER,
      audience: value.JWT_AUDIENCE,
      privateKeyPem: value.JWT_PRIVATE_KEY_PEM.replaceAll('\\n', '\n'),
      publicKeyPem: value.JWT_PUBLIC_KEY_PEM.replaceAll('\\n', '\n'),
      accessTtlSeconds: value.AUTH_ACCESS_TTL_SECONDS,
    },
    tokenHmac: {
      keyId: value.TOKEN_HMAC_KEY_ID,
      key: value.TOKEN_HMAC_KEY_BASE64,
    },
    encryption: {
      keyId: value.ENCRYPTION_KEY_ID,
      key: value.ENCRYPTION_KEY_BASE64,
    },
    password: {
      pepperId: value.PASSWORD_PEPPER_ID,
      pepper: value.PASSWORD_PEPPER,
    },
    hostnameCache: {
      positiveTtlSeconds: value.PUBLIC_HOST_POSITIVE_TTL_SECONDS,
      negativeTtlSeconds: value.PUBLIC_HOST_NEGATIVE_TTL_SECONDS,
    },
    auth: {
      sessionIdleSeconds: value.AUTH_SESSION_IDLE_SECONDS,
      sessionAbsoluteSeconds: value.AUTH_SESSION_ABSOLUTE_SECONDS,
      challengeTtlSeconds: value.AUTH_CHALLENGE_TTL_SECONDS,
      retryRecoverySeconds: value.AUTH_RETRY_RECOVERY_SECONDS,
      maxActiveSessions: value.AUTH_MAX_ACTIVE_SESSIONS,
      clockSkewSeconds: value.AUTH_CLOCK_SKEW_SECONDS,
      mfaMaxAttempts: value.AUTH_MFA_MAX_ATTEMPTS,
      recentAuthSeconds: value.AUTH_RECENT_AUTH_SECONDS,
      rateLimits: {
        loginUserFailures: value.AUTH_LOGIN_USER_FAILURE_LIMIT,
        loginSourceAttempts: value.AUTH_LOGIN_SOURCE_ATTEMPT_LIMIT,
        loginWindowSeconds: value.AUTH_LOGIN_WINDOW_SECONDS,
        refreshAttempts: value.AUTH_REFRESH_RATE_LIMIT,
        refreshWindowSeconds: value.AUTH_REFRESH_RATE_WINDOW_SECONDS,
        mfaAttempts: value.AUTH_MFA_RATE_LIMIT,
        mfaWindowSeconds: value.AUTH_MFA_RATE_WINDOW_SECONDS,
        sensitiveAttempts: value.AUTH_SENSITIVE_RATE_LIMIT,
        sensitiveWindowSeconds: value.AUTH_SENSITIVE_RATE_WINDOW_SECONDS,
      },
    },
    passwordReset: {
      codeTtlSeconds: value.PASSWORD_RESET_CODE_TTL_SECONDS,
      maxAttempts: value.PASSWORD_RESET_MAX_ATTEMPTS,
    },
    ...(value.MAIL_SMTP_HOST && value.MAIL_SMTP_USER && value.MAIL_SMTP_PASSWORD && value.MAIL_FROM
      ? {
          mail: {
            host: value.MAIL_SMTP_HOST,
            port: value.MAIL_SMTP_PORT,
            user: value.MAIL_SMTP_USER,
            password: value.MAIL_SMTP_PASSWORD,
            from: value.MAIL_FROM,
            fromName: value.MAIL_FROM_NAME,
          },
        }
      : {}),
  } as const;
}

export function loadWorkerConfig(environment: NodeJS.ProcessEnv = process.env) {
  const value = workerEnvironmentSchema.parse(environment);
  return {
    nodeEnv: value.NODE_ENV,
    appEnv: value.APP_ENV,
    databaseUrl: value.DATABASE_URL,
    databasePoolMax: value.DB_POOL_MAX,
    healthPort: value.WORKER_HEALTH_PORT,
    maintenanceIntervalMs: value.MAINTENANCE_INTERVAL_MS,
  } as const;
}

export function loadOutboxDispatcherConfig(environment: NodeJS.ProcessEnv = process.env) {
  const value = outboxDispatcherEnvironmentSchema.parse(environment);
  const base = {
    nodeEnv: value.NODE_ENV,
    appEnv: value.APP_ENV,
    databaseUrl: value.DATABASE_URL,
    databasePoolMax: value.DB_POOL_MAX,
    healthPort: value.OUTBOX_HEALTH_PORT,
    pollIntervalMs: value.OUTBOX_POLL_INTERVAL_MS,
  } as const;
  return value.OUTBOX_SINK_MODE === 'PUBSUB'
    ? ({
        ...base,
        sink: {
          mode: 'PUBSUB',
          topic: value.OUTBOX_PUBSUB_TOPIC!,
        },
      } as const)
    : ({ ...base, sink: { mode: 'LOG' } } as const);
}

export function loadTenantBootstrapConfig(environment: NodeJS.ProcessEnv = process.env) {
  const value = tenantBootstrapEnvironmentSchema.parse(environment);
  return {
    nodeEnv: value.NODE_ENV,
    appEnv: value.APP_ENV,
    databaseUrl: value.DATABASE_URL,
    databasePoolMax: value.DB_POOL_MAX,
    password: {
      pepperId: value.PASSWORD_PEPPER_ID,
      pepper: value.PASSWORD_PEPPER,
    },
  } as const;
}

export function loadOperationsBootstrapConfig(environment: NodeJS.ProcessEnv = process.env) {
  const value = operationsBootstrapEnvironmentSchema.parse(environment);
  return {
    nodeEnv: value.NODE_ENV,
    appEnv: value.APP_ENV,
    databaseUrl: value.DATABASE_URL,
    databasePoolMax: value.DB_POOL_MAX,
  } as const;
}

export function loadOperationsWebConfig(environment: NodeJS.ProcessEnv = process.env) {
  const value = operationsWebEnvironmentSchema.parse(environment);
  if (value.OPERATIONS_API_AUTH_MODE === 'EMBEDDED')
    return { internalApiBase: undefined, apiAuthentication: { mode: 'EMBEDDED' } } as const;
  return value.OPERATIONS_API_AUTH_MODE === 'CLOUD_RUN'
    ? ({
        internalApiBase: value.INTERNAL_API_BASE!,
        apiAuthentication: {
          mode: 'CLOUD_RUN',
          audience: value.OPERATIONS_API_ID_TOKEN_AUDIENCE!,
        },
      } as const)
    : ({
        internalApiBase: value.INTERNAL_API_BASE!,
        apiAuthentication: { mode: 'DIRECT' },
      } as const);
}
