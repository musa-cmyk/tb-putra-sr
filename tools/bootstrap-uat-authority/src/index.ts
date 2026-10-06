import { createDatabase, createPool } from '@tbpsr/database';
import { bootstrapUatAuthority } from './bootstrap.js';
import { loadUatAuthorityConfig } from './config.js';

async function main(): Promise<void> {
  const config = loadUatAuthorityConfig();
  const db = createDatabase(createPool(config.databaseUrl, { max: config.databasePoolMax }));
  try {
    const result = await bootstrapUatAuthority(db, config, config);
    process.stdout.write(
      `${JSON.stringify({ seed_class: 'BUSINESS_UAT_SEED', environment: 'LOCAL_PRE_UAT', ...result })}\n`,
    );
  } finally {
    await db.destroy();
  }
}

main().catch(() => {
  // Database/configuration errors can contain credentials; keep CLI failure output redacted.
  process.stderr.write(
    'Local pre-UAT authority bootstrap failed; verify environment, identity, catalog, and transaction evidence locally.\n',
  );
  process.exitCode = 1;
});
