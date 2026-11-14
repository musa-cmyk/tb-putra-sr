import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesOnlyFixture } from '../helpers/sales-only.fixture.js';
import { salesManualPermissions } from '../../src/modules/sales/sales-manual-permissions.js';
import { authorizeSalesManualPosOperation } from '../../src/modules/sales/sales-manual-pos-authority.js';
import { SalesDraftRuntime } from '../../src/modules/sales/sales-draft-runtime.js';
import { SalesDraftDiscountReadService } from '../../src/modules/sales/sales-draft-discount-read.service.js';

const operations = ['PRICE_OVERRIDE', 'LIMIT_MANAGE', 'BELOW_MINIMUM_APPROVE'] as const;
describe.skipIf(!process.env.LOCAL024_RUN)(
  'SB-02: catalog terpisah dan default DENY tanpa grant',
  () => {
    let pg: Awaited<ReturnType<typeof local024Postgres>>;
    let f: Awaited<ReturnType<typeof salesOnlyFixture>>;
    let tables: string[] = [];
    let beforeFixtureGrants: string;
    const checks: string[] = [];
    const grants = async () =>
      (
        await sql<{
          n: string;
        }>`SELECT count(*)::text n FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE p.code IN (${sql.join(Object.values(salesManualPermissions))})`.execute(
          pg.database,
        )
      ).rows[0]!.n;
    const snapshot = async () => {
      const result: Record<string, unknown[]> = {};
      for (const table of tables)
        result[table] = (
          await sql`SELECT to_jsonb(t) row_snapshot FROM ${sql.table(table)} t ORDER BY to_jsonb(t)::text`.execute(
            pg.database,
          )
        ).rows;
      return result;
    };
    const readonlyCheck = async (id: string, action: () => Promise<unknown>) => {
      const before = await snapshot();
      await action();
      expect(await snapshot()).toEqual(before);
      expect(await grants()).toBe('0');
      checks.push(id);
    };
    const authorize = (trx: Transaction<DatabaseSchema>, operation: unknown) =>
      authorizeSalesManualPosOperation(
        trx,
        f.cashier,
        f.writer.access,
        f.runtime,
        f.context,
        operation,
      );
    beforeAll(async () => {
      pg = await local024Postgres();
      beforeFixtureGrants = await grants();
      f = await salesOnlyFixture(pg.database);
      tables = (
        await sql<{
          table_name: string;
        }>`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`.execute(
          pg.database,
        )
      ).rows.map((row) => row.table_name);
    }, 60000);
    afterAll(async () => {
      try {
        if (process.env.LOCAL024_OUTPUT)
          await writeFile(
            join(process.env.LOCAL024_OUTPUT, 'sales-manual-permission-proof.json'),
            JSON.stringify(
              {
                checks,
                tables: tables.length,
                beforeFixtureGrants,
                finalGrants: await grants(),
                scope: 'SALES_BINDING_PART2_PERMISSION_CATALOG_DENY',
                positiveGrantCampaign: 'NOT_RUN_NO_NEW_GRANTS',
                progressPercent: 52.25,
              },
              null,
              2,
            ),
          );
      } finally {
        await pg?.close();
      }
    });
    it('migration36 mendaftarkan tiga kode sensitif berbeda tanpa memberi grant', async () =>
      readonlyCheck('CATALOG_NO_GRANTS', async () => {
        const rows = (
          await sql<{
            code: string;
            module: string;
            action: string;
            sensitive: boolean;
          }>`SELECT code,module,action,sensitive FROM permissions WHERE code IN (${sql.join(Object.values(salesManualPermissions))}) ORDER BY code`.execute(
            pg.database,
          )
        ).rows;
        expect(rows).toHaveLength(3);
        expect(new Set(rows.map((row) => row.module + ':' + row.action)).size).toBe(3);
        expect(rows.every((row) => row.sensitive)).toBe(true);
        expect(beforeFixtureGrants).toBe('0');
        expect(
          (
            await sql<{
              version: string;
            }>`SELECT version FROM schema_migrations WHERE version='000036'`.execute(pg.database)
          ).rows[0]?.version,
          // Later migrations exist; the proof is that 000036 itself is applied.
        ).toBe('000036');
      }));
    it.each(operations)(
      'kasir dengan Sales create/read/update tetap ditolak untuk %s',
      async (operation) =>
        readonlyCheck('SALES_ONLY_DENY_' + operation, () =>
          pg.database.transaction().execute(async (trx) => {
            await expect(authorize(trx, operation)).rejects.toMatchObject({ code: 'FORBIDDEN' });
          }),
        ),
    );
    it('flag system_role tidak memberi pengecualian otomatis untuk ketiga izin', async () =>
      readonlyCheck('SYSTEM_ROLE_NO_BYPASS', async () => {
        const marker = new Error('ROLLBACK_SYNTHETIC_ROLE_FLAG');
        await expect(
          pg.database.transaction().execute(async (trx) => {
            await sql`UPDATE roles SET system_role=true WHERE company_id=${f.company} AND id=${f.role}`.execute(
              trx,
            );
            for (const operation of operations)
              await expect(
                authorizeSalesManualPosOperation(
                  trx,
                  f.actor,
                  f.writer.access,
                  f.runtime,
                  f.context,
                  operation,
                ),
              ).rejects.toMatchObject({ code: 'FORBIDDEN' });
            throw marker;
          }),
        ).rejects.toBe(marker);
      }));
    it('sesi/epoch atau konteks palsu ditolak sebelum izin', async () =>
      readonlyCheck('SESSION_CONTEXT_RECHECK', () =>
        pg.database.transaction().execute(async (trx) => {
          await expect(
            authorizeSalesManualPosOperation(
              trx,
              { ...f.cashier, securityEpoch: f.cashier.securityEpoch + 1 },
              f.writer.access,
              f.runtime,
              f.context,
              'PRICE_OVERRIDE',
            ),
          ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
          await expect(
            authorizeSalesManualPosOperation(
              trx,
              f.cashier,
              f.writer.access,
              f.runtime,
              { ...f.context, branch_id: randomUUID() },
              'PRICE_OVERRIDE',
            ),
          ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
        }),
      ));
    it('nama izin atau operation lain dari caller tidak dapat dipakai', async () =>
      readonlyCheck('STRICT_OPERATION', () =>
        pg.database.transaction().execute(async (trx) => {
          for (const operation of [
            'sales.order.update',
            'toString',
            '__proto__',
            { permission_code: 'sales.order.create' },
          ])
            await expect(authorize(trx, operation)).rejects.toMatchObject({ name: 'ZodError' });
        }),
      ));
    it('runtime yang tidak terverifikasi tetap tertutup', async () =>
      readonlyCheck('DEFAULT_RUNTIME', () =>
        pg.database.transaction().execute(async (trx) => {
          await expect(
            authorizeSalesManualPosOperation(
              trx,
              f.cashier,
              f.writer.access,
              new SalesDraftRuntime(),
              f.context,
              'PRICE_OVERRIDE',
            ),
          ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
        }),
      ));
    it('jalur DRAFT existing tetap bekerja sesudah catalog baru, tanpa izin manual', async () => {
      const row = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
      await readonlyCheck('EXISTING_DRAFT_COMPATIBILITY', () =>
        pg.database.transaction().execute(async (trx) => {
          const result = await new SalesDraftDiscountReadService(
            f.writer.access,
            f.runtime,
          ).readWithinTransaction(
            f.cashier,
            { order_id: row.id, expected_order_version: 1 },
            f.context,
            trx,
          );
          expect(result).toMatchObject({
            subtotal: '10.01',
            discount_total: '0.00',
            usable_for_sale: false,
            observed_order_version: 1,
          });
          await expect(authorize(trx, 'PRICE_OVERRIDE')).rejects.toMatchObject({
            code: 'FORBIDDEN',
          });
        }),
      );
    });
  },
);
