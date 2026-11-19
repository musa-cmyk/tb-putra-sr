import { loadOperationsBootstrapConfig } from '@tbpsr/config';
import { createDatabase, createPool, type JsonValue } from '@tbpsr/database';
import { z } from 'zod';
import { bootstrapOperations } from './bootstrap.js';
import { bootstrapOwnerAuthority } from './owner-authority.js';

const code = (maximum: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(maximum)
    .regex(/^[A-Z0-9_.-]+$/);

const address = z.string().transform((value, context): Record<string, JsonValue> => {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      context.addIssue({ code: 'custom', message: 'must be a JSON object' });
      return z.NEVER;
    }
    return parsed as Record<string, JsonValue>;
  } catch {
    context.addIssue({ code: 'custom', message: 'must be valid JSON' });
    return z.NEVER;
  }
});

const input = z
  .object({
    OPERATIONS_BOOTSTRAP_COMPANY_CODE: code(32),
    OPERATIONS_BOOTSTRAP_BRANCH_CODE: code(32),
    OPERATIONS_BOOTSTRAP_BRANCH_NAME: z.string().trim().min(1).max(160),
    OPERATIONS_BOOTSTRAP_BRANCH_ADDRESS_JSON: address,
    OPERATIONS_BOOTSTRAP_WAREHOUSE_CODE: code(32),
    OPERATIONS_BOOTSTRAP_WAREHOUSE_NAME: z.string().trim().min(1).max(160),
    OPERATIONS_BOOTSTRAP_WAREHOUSE_ADDRESS_JSON: address,
    OPERATIONS_BOOTSTRAP_STOCK_LOCATION_CODE: code(48),
    OPERATIONS_BOOTSTRAP_STOCK_LOCATION_NAME: z.string().trim().min(1).max(160),
    OPERATIONS_BOOTSTRAP_ACTOR_USERNAME: z.string().trim().min(1).max(96),
  })
  .parse(process.env);

const config = loadOperationsBootstrapConfig();
if (config.appEnv === 'production') {
  throw new Error(
    'Production operations bootstrap is not approved; use an approved production configuration/import ceremony',
  );
}

const pool = createPool(config.databaseUrl, { max: config.databasePoolMax });
const db = createDatabase(pool);

try {
  const result = await bootstrapOperations(db, config, {
    companyCode: input.OPERATIONS_BOOTSTRAP_COMPANY_CODE,
    branchCode: input.OPERATIONS_BOOTSTRAP_BRANCH_CODE,
    branchName: input.OPERATIONS_BOOTSTRAP_BRANCH_NAME,
    branchAddress: input.OPERATIONS_BOOTSTRAP_BRANCH_ADDRESS_JSON,
    warehouseCode: input.OPERATIONS_BOOTSTRAP_WAREHOUSE_CODE,
    warehouseName: input.OPERATIONS_BOOTSTRAP_WAREHOUSE_NAME,
    warehouseAddress: input.OPERATIONS_BOOTSTRAP_WAREHOUSE_ADDRESS_JSON,
    stockLocationCode: input.OPERATIONS_BOOTSTRAP_STOCK_LOCATION_CODE,
    stockLocationName: input.OPERATIONS_BOOTSTRAP_STOCK_LOCATION_NAME,
    actorUsername: input.OPERATIONS_BOOTSTRAP_ACTOR_USERNAME,
  });
  process.stdout.write(`${JSON.stringify({ seed_class: 'BUSINESS_SEED', ...result })}\n`);
  // SETUP-03 (Owner decision 2026-11-19): the store Owner holds every work permission.
  const owner = await bootstrapOwnerAuthority(db, config, {
    companyCode: input.OPERATIONS_BOOTSTRAP_COMPANY_CODE,
    actorUsername: input.OPERATIONS_BOOTSTRAP_ACTOR_USERNAME,
  });
  process.stdout.write(`${JSON.stringify({ owner_authority: owner })}\n`);
} finally {
  await db.destroy();
}
