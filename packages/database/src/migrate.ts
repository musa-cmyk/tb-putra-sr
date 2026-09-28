import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool, PoolClient } from 'pg';

interface AppliedMigration {
  version: string;
  checksum: string;
}

export interface MigrationManifestEntry extends AppliedMigration {
  name: string;
}

export type MigrationVerifier = (pool: Pool) => Promise<void>;

const MIGRATION_LOCK = 748_850_001;

export async function migrationFiles(directory: string): Promise<string[]> {
  return (await readdir(directory)).filter((name) => /^\d{6}_[a-z0-9_]+\.sql$/.test(name)).sort();
}

export function committedMigrationsDirectory(): string {
  return fileURLToPath(new URL('../migrations', import.meta.url));
}

export async function loadMigrationManifest(
  directory = committedMigrationsDirectory(),
): Promise<MigrationManifestEntry[]> {
  return Promise.all(
    (await migrationFiles(directory)).map(async (name) => {
      const sql = await readFile(resolve(directory, name), 'utf8');
      return {
        version: name.slice(0, 6),
        name,
        checksum: createHash('sha256').update(sql).digest('hex'),
      };
    }),
  );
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

export async function withMigrationLock<T>(
  pool: Pool,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let locked = false;
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK]);
    locked = true;
    return await operation(client);
  } finally {
    try {
      if (locked) await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK]);
    } finally {
      client.release();
    }
  }
}

export async function precheckMigrationRelease(client: PoolClient): Promise<void> {
  await client.query('SELECT 1');
  const metadata = await client.query<{ relation_name: string | null }>(
    "SELECT to_regclass('public.schema_migrations')::text AS relation_name",
  );
  if (metadata.rows[0]?.relation_name) {
    await client.query('SELECT version, checksum FROM schema_migrations ORDER BY version');
  }
}

export async function runMigrationsOnConnection(
  client: PoolClient,
  directory: string,
): Promise<string[]> {
  const appliedNow: string[] = [];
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
}

export async function runMigrations(pool: Pool, directory: string): Promise<string[]> {
  return withMigrationLock(pool, (client) => runMigrationsOnConnection(client, directory));
}

async function verifyManifest(
  connection: Pool | PoolClient,
  expected: MigrationManifestEntry[],
): Promise<void> {
  const result = await connection.query<AppliedMigration>(
    'SELECT version, checksum FROM schema_migrations',
  );
  const applied = new Map(result.rows.map((row) => [row.version, row.checksum]));
  for (const migration of expected) {
    if (applied.get(migration.version) !== migration.checksum) {
      throw new Error(`Migration verification failed for ${migration.name}`);
    }
  }
}

export async function verifyMigrationsOnConnection(
  client: PoolClient,
  directory = committedMigrationsDirectory(),
): Promise<void> {
  await verifyManifest(client, await loadMigrationManifest(directory));
}

export function createMigrationVerifier(
  directory = committedMigrationsDirectory(),
): MigrationVerifier {
  let manifestPromise: Promise<MigrationManifestEntry[]> | undefined;
  return async (pool) => {
    manifestPromise ??= loadMigrationManifest(directory);
    await verifyManifest(pool, await manifestPromise);
  };
}

export async function verifyMigrations(
  pool: Pool,
  directory = committedMigrationsDirectory(),
): Promise<void> {
  await createMigrationVerifier(directory)(pool);
}
