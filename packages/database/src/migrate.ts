import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Pool, PoolClient } from 'pg';

interface AppliedMigration {
  version: string;
  checksum: string;
}

const MIGRATION_LOCK = 748_850_001;

export async function migrationFiles(directory: string): Promise<string[]> {
  return (await readdir(directory)).filter((name) => /^\d{6}_[a-z0-9_]+\.sql$/.test(name)).sort();
}

async function ensureMetadata(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version varchar(6) PRIMARY KEY,
      name varchar(160) NOT NULL,
      checksum char(64) NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

export async function runMigrations(pool: Pool, directory: string): Promise<string[]> {
  const client = await pool.connect();
  const appliedNow: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK]);
    await ensureMetadata(client);
    const existing = await client.query<AppliedMigration>(
      'SELECT version, checksum FROM schema_migrations ORDER BY version',
    );
    const byVersion = new Map(existing.rows.map((row) => [row.version, row.checksum]));

    for (const file of await migrationFiles(directory)) {
      const version = file.slice(0, 6);
      const sql = await readFile(resolve(directory, file), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const prior = byVersion.get(version);
      if (prior) {
        if (prior !== checksum) throw new Error(`Committed migration ${file} checksum changed`);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations(version, name, checksum) VALUES ($1, $2, $3)',
          [version, file, checksum],
        );
        await client.query('COMMIT');
        appliedNow.push(file);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
    return appliedNow;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK]);
    client.release();
  }
}

export async function verifyMigrations(pool: Pool, directory: string): Promise<void> {
  const expected = await migrationFiles(directory);
  const result = await pool.query<AppliedMigration>(
    'SELECT version, checksum FROM schema_migrations',
  );
  const applied = new Map(result.rows.map((row) => [row.version, row.checksum]));
  for (const file of expected) {
    const sql = await readFile(resolve(directory, file), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    if (applied.get(file.slice(0, 6)) !== checksum) {
      throw new Error(`Migration verification failed for ${file}`);
    }
  }
}
