import { createDatabase, createPool } from '@tbpsr/database';
import { bootstrapUatAuthority } from './bootstrap.js';
import { loadUatAuthorityConfig } from './config.js';

async function main() {
  const config = loadUatAuthorityConfig();
  if (process.env.NODE_ENV === 'production') throw new Error('Local development is required');
  const db = createDatabase(createPool(config.databaseUrl, { max: config.databasePoolMax }));
  try {
    const result = await bootstrapUatAuthority(db, config, config, 'F2A');
    process.stdout.write(
      `${JSON.stringify({ seed_class: 'BUSINESS_UAT_SEED', environment: 'LOCAL_PRE_UAT', ...result })}\n`,
    );
  } finally {
    await db.destroy();
  }
}

main().catch(() => {
  process.stderr.write(
    'Local inventory authority bootstrap failed; verify the local target, authority, catalog and evidence.\n',
  );
  process.exitCode = 1;
});
