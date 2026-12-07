import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricingPostgres } from '../helpers/pricing.fixture.js';
import { usedPermissionCodes } from '../helpers/permission-usage.js';

// Owner fix 2026-11-15: a permission code checked by an endpoint or service but absent from the
// migrated catalog can never be granted, so the feature is dead for every user.
describe.skipIf(process.env.RUN_POSTGRES_INTEGRATION !== 'true')(
  'katalog izin memuat semua izin yang dipakai kode',
  () => {
    let pg: Awaited<ReturnType<typeof pricingPostgres>>;
    beforeAll(async () => {
      pg = await pricingPostgres();
    });
    afterAll(async () => {
      await pg?.close();
    });

    it('every checked permission exists after the full release', async () => {
      const catalog = new Set(
        (await sql<{ code: string }>`SELECT code FROM permissions`.execute(pg.database)).rows.map(
          (row) => row.code,
        ),
      );
      const missing = [...usedPermissionCodes()]
        .filter(([code]) => !catalog.has(code))
        .map(([code, file]) => `${code} (${file})`);
      expect(missing).toEqual([]);
      // Scanning every source file grows with the codebase; 5 s is too tight on a busy runner.
    }, 30000);

    it('000069 rows are catalog only and granted to nobody', async () => {
      const rows = (
        await sql<{
          code: string;
          grants: number;
        }>`SELECT p.code,(SELECT count(*)::int FROM role_permissions rp WHERE rp.permission_id=p.id) AS grants
          FROM permissions p WHERE p.id BETWEEN '5a1e0000-0000-4000-8000-000000000906'::uuid
            AND '5a1e0000-0000-4000-8000-000000000917'::uuid ORDER BY p.id`.execute(pg.database)
      ).rows;
      expect(rows.map((row) => row.code)).toEqual([
        'admin.document_sequence.create',
        'master.payment_method.update',
        'admin.branch.update',
        'admin.warehouse.update',
        'admin.counter.update',
        'attachment.create',
        'attachment.read',
        'delivery.order.read',
        'finance.receivable.read',
        'reconciliation.read',
        'report.generate',
        'report.read',
      ]);
      expect(rows.every((row) => row.grants === 0)).toBe(true);
    });
  },
);
