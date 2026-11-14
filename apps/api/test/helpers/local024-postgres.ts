import { createPool } from '@tbpsr/database';
import { pricingPostgres } from './pricing.fixture.js';

// Validasi ownership SEBELUM release/migration; tidak menerima CI/UAT fallback.
export async function local024Postgres() {
  const run = process.env.LOCAL024_RUN;
  const address = process.env.PRICING_TEST_DATABASE_URL;
  if (
    !run ||
    !/^\d{17}_[a-f0-9]{6}$/.test(run) ||
    !address ||
    process.env.PRICING_TEST_DISPOSABLE !== 'true'
  )
    throw Error('Target LOCAL024 sintetis eksplisit wajib.');
  const url = new URL(address);
  if (
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    url.pathname !== '/pricing_test_local024_' + run
  )
    throw Error('Target LOCAL024 tidak sesuai ownership.');
  const pool = createPool(address);
  try {
    const result = await pool.query<{ name: string; marker: string | null }>(
      "SELECT current_database() name,shobj_description(oid,'pg_database') marker FROM pg_database WHERE datname=current_database()",
    );
    const marker = JSON.parse(result.rows[0]?.marker ?? 'null') as {
      purpose?: string;
      run?: string;
    } | null;
    if (
      result.rows[0]?.name !== url.pathname.slice(1) ||
      marker?.purpose !== 'local024-draft-disposable' ||
      marker?.run !== run
    )
      throw Error('Purpose LOCAL024 tidak cocok; migrasi tidak dijalankan.');
  } finally {
    await pool.end();
  }
  return pricingPostgres();
}
