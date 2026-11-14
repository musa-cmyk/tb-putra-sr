import { afterAll, describe, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';

// Target wajib lulus ownership LOCAL024 sebelum mengaktifkan suite transfer lama.
// Env hanya pada worker tes ini; tidak ada CI/UAT fallback atau URL dari konfigurasi aplikasi.
if (process.env.LOCAL024_RUN) {
  const pg = await local024Postgres();
  process.env.RUN_POSTGRES_INTEGRATION = 'true';
  process.env.DATABASE_URL = process.env.PRICING_TEST_DATABASE_URL;
  afterAll(async () => {
    await pg.close();
  });
  await import('./stock-transfer.postgres.integration.test.js');
} else {
  // Without the LOCAL024 run gate the file would contain no suite and fail as "No test suite found".
  describe.skip('LOCAL024 sales transfer compatibility (requires LOCAL024_RUN)', () => {
    it('runs the canonical transfer suite against the LOCAL024 database', () => {});
  });
}
