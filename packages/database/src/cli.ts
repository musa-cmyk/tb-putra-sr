import { createPool } from './index.js';
import { committedMigrationsDirectory, runMigrations, verifyMigrations } from './migrate.js';
import { executeDatabaseReleaseCli } from './release-cli.js';
import { runDatabaseRelease } from './release.js';

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  const directory = committedMigrationsDirectory();
  if (process.argv[2] === 'release') {
    process.exitCode = await executeDatabaseReleaseCli({
      connectionString,
      createRuntime: (databaseUrl) => {
        const pool = createPool(databaseUrl);
        return {
          run: (logger) => runDatabaseRelease(pool, directory, logger),
          close: () => pool.end(),
        };
      },
      stdout: process.stdout,
      stderr: process.stderr,
    });
    return;
  }

  if (!connectionString) throw new Error('DATABASE_URL is required');
  const pool = createPool(connectionString);
  try {
    if (process.argv[2] === 'migrate') {
      const applied = await runMigrations(pool, directory);
      process.stdout.write(`${JSON.stringify({ applied })}\n`);
    } else if (process.argv[2] === 'verify') {
      await verifyMigrations(pool, directory);
      process.stdout.write('{"verified":true}\n');
    } else {
      throw new Error('Expected migrate, verify, or release');
    }
  } finally {
    await pool.end();
  }
}

void main();
