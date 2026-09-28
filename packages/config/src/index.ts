import { z } from 'zod';

const positiveInt = z.coerce.number().int().positive();
const nonNegativeInt = z.coerce.number().int().nonnegative();
const base64Key = z.string().transform((value, context) => {
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length !== 32) {
    context.addIssue({ code: 'custom', message: 'must decode to exactly 32 bytes' });
    return z.NEVER;
  }
  return bytes;
});

const serverEnvironmentSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    APP_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
    DATABASE_URL: z
      .string()
      .url()
      .refine((value) => /^postgres(?:ql)?:\/\//.test(value), {
        message: 'must be a PostgreSQL URL',
      }),
    API_PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
    WORKER_HEALTH_PORT: z.coerce.number().int().min(1).max(65_535).default(4001),
    OUTBOX_HEALTH_PORT: z.coerce.number().int().min(1).max(65_535).default(4002),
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
  })
  .superRefine((value, context) => {
    if (value.AUTH_SESSION_IDLE_SECONDS > value.AUTH_SESSION_ABSOLUTE_SECONDS) {
      context.addIssue({
        code: 'custom',
        path: ['AUTH_SESSION_IDLE_SECONDS'],
        message: 'idle timeout cannot exceed absolute lifetime',
      });
    }
    if (value.APP_ENV === 'production' && value.DATABASE_URL.includes('localhost')) {
      context.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message: 'production database cannot be localhost',
      });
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

export type ServerConfig = ReturnType<typeof loadServerConfig>;

export function loadServerConfig(environment: NodeJS.ProcessEnv = process.env) {
  const value = serverEnvironmentSchema.parse(environment);
  return {
    nodeEnv: value.NODE_ENV,
    appEnv: value.APP_ENV,
    databaseUrl: value.DATABASE_URL,
    apiPort: value.API_PORT,
    workerHealthPort: value.WORKER_HEALTH_PORT,
    outboxHealthPort: value.OUTBOX_HEALTH_PORT,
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
  } as const;
}
