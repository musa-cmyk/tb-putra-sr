import { loadOperationsBootstrapConfig } from '@tbpsr/config';
import { z } from 'zod';

export function assertLocalUatTarget(
  appEnv: string | undefined,
  databaseUrl: string,
  nodeEnv?: string,
) {
  const url = new URL(databaseUrl);
  if (
    appEnv !== 'development' ||
    nodeEnv === 'production' ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['postgres', 'localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  ) {
    throw new Error('Explicit local development PostgreSQL is required');
  }
}

export function loadUatCheckerConfig(environment: NodeJS.ProcessEnv = process.env) {
  assertLocalUatTarget(environment.APP_ENV, environment.DATABASE_URL ?? '', environment.NODE_ENV);
  const input = z
    .object({
      BOOTSTRAP_COMPANY_CODE: z.string().trim().min(1).max(32),
      BOOTSTRAP_ADMIN_USERNAME: z.string().trim().min(1).max(96),
      UAT_CHECKER_USERNAME: z.string().trim().min(1).max(96),
      UAT_CHECKER_PASSWORD: z.string().min(16).max(1024),
      PASSWORD_PEPPER_ID: z.string().min(1),
      PASSWORD_PEPPER: z.string().min(24),
    })
    .parse(environment);
  return {
    ...loadOperationsBootstrapConfig(environment),
    companyCode: input.BOOTSTRAP_COMPANY_CODE,
    administratorUsername: input.BOOTSTRAP_ADMIN_USERNAME,
    checkerUsername: input.UAT_CHECKER_USERNAME,
    checkerPassword: input.UAT_CHECKER_PASSWORD,
    password: { pepperId: input.PASSWORD_PEPPER_ID, pepper: input.PASSWORD_PEPPER },
  };
}
