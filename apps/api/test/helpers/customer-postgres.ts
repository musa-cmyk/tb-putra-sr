import { createPool, createDatabase, runDatabaseRelease } from '@tbpsr/database';
export async function customerPostgres() {
  const ciDisposable =
    process.env.CI === 'true' &&
    process.env.GITHUB_ACTIONS === 'true' &&
    process.env.RUN_POSTGRES_INTEGRATION === 'true';
  const address =
    process.env.CUSTOMER_TEST_DATABASE_URL ?? (ciDisposable ? process.env.DATABASE_URL : undefined);
  if (!address)
    throw new Error('CUSTOMER_TEST_DATABASE_URL is required for disposable native tests');
  const url = new URL(address);
  const permitted =
    (process.env.CUSTOMER_TEST_DISPOSABLE === 'true' &&
      /^\/customer_1a[12]_[a-z0-9_]+$/.test(url.pathname)) ||
    (ciDisposable && url.pathname === '/tbpsr_test');
  if (!permitted || !['127.0.0.1', 'localhost'].includes(url.hostname)) {
    throw new Error('Customer tests require an explicitly disposable local customer_1a1 database');
  }
  const pool = createPool(address);
  const actual = await pool.query<{ name: string; version: string }>(
    "SELECT current_database() name,current_setting('server_version') version",
  );
  if (
    actual.rows[0]?.name !== url.pathname.slice(1) ||
    !actual.rows[0]?.version.startsWith('17.')
  ) {
    await pool.end();
    throw new Error('Disposable PostgreSQL 17 identity verification failed');
  }
  await runDatabaseRelease(pool);
  const database = createDatabase(pool);
  return { pool, database, close: () => database.destroy() };
}
