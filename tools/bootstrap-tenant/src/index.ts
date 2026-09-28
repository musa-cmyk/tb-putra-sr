import { loadTenantBootstrapConfig } from '@tbpsr/config';
import { createDatabase, createPool } from '@tbpsr/database';
import { z } from 'zod';
import { bootstrapTenant } from './bootstrap.js';

const input = z
  .object({
    BOOTSTRAP_COMPANY_CODE: z
      .string()
      .trim()
      .min(1)
      .max(32)
      .regex(/^[A-Z0-9_.-]+$/),
    BOOTSTRAP_COMPANY_NAME: z.string().trim().min(1).max(160),
    BOOTSTRAP_ADMIN_USERNAME: z.string().trim().min(1).max(96),
    BOOTSTRAP_ADMIN_EMAIL: z.email().max(160).optional(),
    BOOTSTRAP_ADMIN_PASSWORD: z.string().min(16).max(1024),
    BOOTSTRAP_OPERATIONS_HOSTNAME: z.string().trim().min(1).max(253),
  })
  .parse(process.env);

const config = loadTenantBootstrapConfig();
if (config.appEnv === 'production') {
  throw new Error(
    'Production bootstrap ceremony is outside F0-A and must be explicitly approved before use',
  );
}

const pool = createPool(config.databaseUrl, { max: config.databasePoolMax });
const db = createDatabase(pool);

try {
  const result = await bootstrapTenant(db, config, {
    companyCode: input.BOOTSTRAP_COMPANY_CODE,
    companyName: input.BOOTSTRAP_COMPANY_NAME,
    administratorUsername: input.BOOTSTRAP_ADMIN_USERNAME,
    administratorEmail: input.BOOTSTRAP_ADMIN_EMAIL ?? null,
    administratorPassword: input.BOOTSTRAP_ADMIN_PASSWORD,
    operationsHostname: input.BOOTSTRAP_OPERATIONS_HOSTNAME,
  });
  process.stdout.write(`${JSON.stringify({ seed_class: 'BOOTSTRAP_SEED', ...result })}\n`);
} finally {
  await db.destroy();
}
