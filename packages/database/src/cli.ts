import { resolve } from 'node:path';
import { createPool } from './index.js';
import { runMigrations, verifyMigrations } from './migrate.js';

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is required');
  const pool = createPool(connectionString);
  const directory = resolve(process.cwd(), 'packages/database/migrations');
  try {
    if (process.argv[2] === 'migrate') {
      const applied = await runMigrations(pool, directory);
      process.stdout.write(`${JSON.stringify({ applied })}\n`);
    } else if (process.argv[2] === 'verify') {
      await verifyMigrations(pool, directory);
      process.stdout.write('{"verified":true}\n');
    } else {
      throw new Error('Expected migrate or verify');
    }
  } finally {
    await pool.end();
  }
}

void main();
