import { loadOperationsBootstrapConfig } from '@tbpsr/config';
import { createDatabase, createPool } from '@tbpsr/database';
import { z } from 'zod';
import {
  assertLocalInventoryUatConfig,
  bootstrapInventoryUatConfig,
} from './inventory-uat-config.js';

async function main() {
  // Explicit environment is checked before shared configuration defaults.
  assertLocalInventoryUatConfig({
    appEnv: process.env.APP_ENV ?? '',
    databaseUrl: process.env.DATABASE_URL ?? '',
    ...(process.env.NODE_ENV ? { nodeEnv: process.env.NODE_ENV } : {}),
  });
  if (process.argv.length > 2) throw new Error('Unsupported inventory UAT configuration arguments');
  const input = z
    .object({
      OPERATIONS_BOOTSTRAP_COMPANY_CODE: z.string().min(1),
      OPERATIONS_BOOTSTRAP_ACTOR_USERNAME: z.string().min(1),
    })
    .parse(process.env);
  const config = loadOperationsBootstrapConfig();
  const db = createDatabase(createPool(config.databaseUrl, { max: config.databasePoolMax }));
  try {
    const result = await bootstrapInventoryUatConfig(db, config, {
      companyCode: input.OPERATIONS_BOOTSTRAP_COMPANY_CODE,
      actorUsername: input.OPERATIONS_BOOTSTRAP_ACTOR_USERNAME,
    });
    process.stdout.write(
      `${JSON.stringify({ seed_class: 'BUSINESS_UAT_SEED', environment: 'LOCAL_PRE_UAT', ...result })}\n`,
    );
  } finally {
    await db.destroy();
  }
}
main().catch(() => {
  process.stderr.write(
    'Explicit inventory UAT configuration failed; verify local target, approved hierarchy, authority and configuration conflicts.\n',
  );
  process.exitCode = 1;
});
