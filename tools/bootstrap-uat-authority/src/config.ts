import { loadOperationsBootstrapConfig } from '@tbpsr/config';
import { z } from 'zod';

export function loadUatAuthorityConfig(environment: NodeJS.ProcessEnv = process.env) {
  // Check the explicit input before the shared runtime schema can supply a default.
  if (environment.APP_ENV !== 'development') {
    throw new Error('Local pre-UAT authority bootstrap requires APP_ENV=development');
  }
  const input = z
    .object({
      BOOTSTRAP_COMPANY_CODE: z
        .string()
        .trim()
        .min(1)
        .max(32)
        .regex(/^[A-Z0-9_.-]+$/),
      BOOTSTRAP_ADMIN_USERNAME: z.string().trim().min(1).max(96),
    })
    .parse(environment);
  const runtime = loadOperationsBootstrapConfig(environment);
  if (
    !['postgres', 'localhost', '127.0.0.1', '[::1]'].includes(new URL(runtime.databaseUrl).hostname)
  ) {
    throw new Error('Local pre-UAT authority bootstrap requires a local PostgreSQL target');
  }
  return {
    ...runtime,
    ...(environment.NODE_ENV ? { nodeEnv: environment.NODE_ENV } : {}),
    companyCode: input.BOOTSTRAP_COMPANY_CODE,
    administratorUsername: input.BOOTSTRAP_ADMIN_USERNAME,
  };
}
