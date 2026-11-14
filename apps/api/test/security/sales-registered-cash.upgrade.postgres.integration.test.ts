import 'reflect-metadata';
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createPool, createDatabase, runDatabaseRelease } from '@tbpsr/database';
import { sql } from 'kysely';
import { describe, it, expect } from 'vitest';
import { salesRegisteredCashFixture } from '../helpers/sales-registered-cash.fixture.js';
describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL025-P5 upgrade44 ke45', () => {
  it('histori94 tabel dan receipt walk-in tetap; customer CASH sesudah upgrade', async () => {
    const run = process.env.LOCAL024_RUN!,
      output = process.env.LOCAL024_OUTPUT!,
      address = process.env.PRICING_TEST_DATABASE_URL!,
      url = new URL(address);
    if (
      !/^\d{17}_[a-f0-9]{6}$/.test(run) ||
      process.env.PRICING_TEST_DISPOSABLE !== 'true' ||
      url.hostname !== '127.0.0.1' ||
      url.pathname !== '/pricing_test_local024_' + run ||
      resolve(output) !== resolve(process.cwd(), '.local/local024-native', run)
    )
      throw Error('Target upgrade bukan database sintetis milik run.');
    const pool = createPool(address),
      db = createDatabase(pool),
      proof = {
        result: 'FAIL',
        checks: [] as string[],
        tables: 0,
        migrations: [] as { path: string; sha256: string }[],
      };
    try {
      const marker = await pool.query<{ marker: string }>(
        "SELECT shobj_description(oid,'pg_database') marker FROM pg_database WHERE datname=current_database()",
      );
      expect(JSON.parse(marker.rows[0]!.marker)).toEqual({
        purpose: 'local024-draft-disposable',
        run,
      });
      const directory = join(output, 'migrations-through44');
      await mkdir(directory, { recursive: false });
      for (const name of (await readdir('packages/database/migrations'))
        .filter((n) => /^\d{6}_.*\.sql$/.test(n) && n.slice(0, 6) <= '000044')
        .sort()) {
        const path = join('packages/database/migrations', name),
          target = join(directory, name);
        await copyFile(path, target);
        const bytes = await readFile(path);
        expect(await readFile(target)).toEqual(bytes);
        proof.migrations.push({ path, sha256: createHash('sha256').update(bytes).digest('hex') });
      }
      await runDatabaseRelease(pool, directory);
      const f = await salesRegisteredCashFixture(db);
      const pickup = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context),
        key = randomUUID();
      const receipt = await f.deliveryConfirm.confirm(
        f.cashier,
        key,
        pickup.id,
        { expected_version: 1 },
        f.context,
      );
      const policy = await f.policy.create(
        f.actor,
        randomUUID(),
        f.policyInput({ effective_from: new Date(Date.now() + 2000).toISOString() }),
      );
      await f.activateReservationPolicy(policy);
      const wait = new Date(policy.effective_from).getTime() - Date.now() + 25;
      if (wait > 0) await new Promise((done) => setTimeout(done, wait));
      const delivery = await f.writer.create(
        f.cashier,
        randomUUID(),
        f.draftInput({ fulfillment_type: 'DELIVERY' }),
        f.context,
      );
      await f.deliveryConfirm.confirm(
        f.cashier,
        randomUUID(),
        delivery.id,
        { expected_version: 1 },
        f.context,
      );
      const tables = (
        await sql<{
          table_name: string;
        }>`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`.execute(
          db,
        )
      ).rows.map((r) => r.table_name);
      proof.tables = tables.length;
      expect(tables).toHaveLength(94);
      const snap = async () => {
        const result: Record<string, unknown[]> = {};
        for (const t of tables)
          result[t] = (
            await sql`SELECT to_jsonb(t) row FROM ${sql.table(t)} t ORDER BY to_jsonb(t)::text`.execute(
              db,
            )
          ).rows;
        return result;
      };
      const before = await snap(),
        upgrade = await runDatabaseRelease(pool);
      expect(upgrade.applied).toEqual(['000045_sales_registered_cash_confirm.sql']);
      const after = await snap();
      for (const t of tables.filter((t) => t !== 'schema_migrations'))
        expect(after[t], t).toEqual(before[t]);
      proof.checks.push('UPGRADE44_TO45_ALL94_HISTORY_PRESERVED');
      expect(
        await f.deliveryConfirm.confirm(
          f.cashier,
          key,
          pickup.id,
          { expected_version: 1 },
          f.context,
        ),
      ).toEqual(receipt);
      expect(await snap()).toEqual(after);
      proof.checks.push('PRE_UPGRADE_WALKIN_RECEIPT_EXACT_REPLAY');
      const customer = await f.writer.create(
        f.cashier,
        randomUUID(),
        f.draftInput({ customer_id: f.customer.id }),
        f.context,
      );
      expect(
        await f.deliveryConfirm.confirm(
          f.cashier,
          randomUUID(),
          customer.id,
          { expected_version: 1 },
          f.context,
        ),
      ).toMatchObject({ customer_id: f.customer.id, status: 'CONFIRMED' });
      proof.checks.push('POST_UPGRADE_CANONICAL_CUSTOMER_CASH');
      proof.result = 'PASS';
    } finally {
      await db.destroy();
      await writeFile(
        join(output, 'sales-registered-cash-upgrade-proof.json'),
        JSON.stringify(proof, null, 2),
      );
    }
  }, 90000);
});
