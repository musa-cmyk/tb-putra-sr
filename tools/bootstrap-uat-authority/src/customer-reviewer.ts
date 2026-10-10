import { createDatabase, createPool } from '@tbpsr/database';
import { bootstrapUatAuthority } from './bootstrap.js';
import { loadUatAuthorityConfig } from './config.js';

async function main() {
  const config = loadUatAuthorityConfig();
  if (config.nodeEnv === 'production' || new URL(config.databaseUrl).pathname !== '/tbpsr')
    throw new Error('Local tbpsr development required');
  const db = createDatabase(createPool(config.databaseUrl, { max: config.databasePoolMax }));
  try {
    const result = await bootstrapUatAuthority(db, config, config, 'CUSTOMER_REVIEWER');
    process.stdout.write(
      `${JSON.stringify({ seed_class: 'BUSINESS_UAT_SEED', environment: 'LOCAL_PRE_UAT', ...result })}\n`,
    );
  } finally {
    await db.destroy();
  }
}
main().catch(() => {
  process.stderr.write(
    'Local customer-reviewer authority ceremony failed; inspect local identity, scope and catalog.\n',
  );
  process.exitCode = 1;
});
