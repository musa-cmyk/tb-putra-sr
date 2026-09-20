import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { Kysely, PGliteDialect } from 'kysely';

const migrationsDirectory = resolve(
  fileURLToPath(new URL('../../database/migrations', import.meta.url)),
);

export async function createTestDatabase(): Promise<{
  database: Database;
  pglite: PGlite;
  close: () => Promise<void>;
}> {
  const pglite = new PGlite({ extensions: { btree_gist } });
  const files = (await readdir(migrationsDirectory)).filter((file) => file.endsWith('.sql')).sort();
  for (const file of files)
    await pglite.exec(await readFile(resolve(migrationsDirectory, file), 'utf8'));
  const database = new Kysely<DatabaseSchema>({ dialect: new PGliteDialect({ pglite }) });
  return {
    database,
    pglite,
    close: async () => {
      await database.destroy();
    },
  };
}

export const TEST_IDS = {
  company: '10000000-0000-4000-8000-000000000001',
  user: '10000000-0000-4000-8000-000000000002',
  otherUser: '10000000-0000-4000-8000-000000000003',
  role: '10000000-0000-4000-8000-000000000004',
  branch: '10000000-0000-4000-8000-000000000005',
  warehouse: '10000000-0000-4000-8000-000000000006',
  counter: '10000000-0000-4000-8000-000000000007',
} as const;
