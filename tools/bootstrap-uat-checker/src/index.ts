import { createDatabase, createPool } from '@tbpsr/database';
import { bootstrapUatChecker } from './bootstrap.js';
import { loadUatCheckerConfig } from './config.js';
async function main() {
  const config = loadUatCheckerConfig();
  const db = createDatabase(createPool(config.databaseUrl, { max: config.databasePoolMax }));
  try {
    process.stdout.write(`${JSON.stringify(await bootstrapUatChecker(db, config, config))}\n`);
  } finally {
    await db.destroy();
  }
}
main().catch(() => {
  process.stderr.write(
    'Local UAT checker setup failed; verify explicit configuration and authority.\n',
  );
  process.exitCode = 1;
});
