import 'reflect-metadata';
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createPool, createDatabase, runDatabaseRelease } from '@tbpsr/database';
import { sql } from 'kysely';
import { describe, it, expect } from 'vitest';
import { salesReservationFixture } from '../helpers/sales-reservation.fixture.js';
import { SalesOrderApprovalService } from '../../src/modules/sales/sales-order-approval.service.js';
import { SalesOrderApprovalAdapter } from '../../src/modules/sales/sales-order-approval.adapter.js';
import { SalesConfirmService } from '../../src/modules/sales/sales-confirm.service.js';
describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL025-P7 upgrade45 ke47', () => {
  it('histori94 tabel dan receipt lama tetap; G2 sesudah upgrade', async () => {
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
      const directory = join(output, 'migrations-through45');
      await mkdir(directory, { recursive: false });
      for (const name of (await readdir('packages/database/migrations'))
        .filter((n) => /^\d{6}_.*\.sql$/.test(n) && n.slice(0, 6) <= '000045')
        .sort()) {
        const path = join('packages/database/migrations', name),
          target = join(directory, name);
        await copyFile(path, target);
        const bytes = await readFile(path);
        expect(await readFile(target)).toEqual(bytes);
        proof.migrations.push({ path, sha256: createHash('sha256').update(bytes).digest('hex') });
      }
      await runDatabaseRelease(pool, directory);
      const f = await salesReservationFixture(db);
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
      expect(upgrade.applied).toEqual([
        '000046_sales_order_approval_recovery.sql',
        '000047_sales_approved_delivery_reservation.sql',
      ]);
      const after = await snap();
      for (const t of tables.filter((t) => !['schema_migrations', 'permissions'].includes(t)))
        expect(after[t], t).toEqual(before[t]);
      for (const row of before.permissions!) expect(after.permissions).toContainEqual(row);
      proof.checks.push('UPGRADE45_TO47_OLD94_TABLE_HISTORY_PRESERVED_CATALOG_ONLY_ADDITION');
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
      const approvals = new SalesOrderApprovalService(f.manual, f.requests, f.reservations);
      new SalesOrderApprovalAdapter(f.registry, approvals).onModuleInit();
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.checkerRole},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code IN('sales.order.read','sales.order.approve') ON CONFLICT DO NOTHING`.execute(
        db,
      );
      const pid = randomUUID();
      await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by) VALUES(${pid},${f.company},'sales','sales.order.approve','COUNTER',${f.counter},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
        db,
      );
      await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by) VALUES(${randomUUID()},${f.company},${pid},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
        db,
      );
      const confirm = new SalesConfirmService(
          db,
          f.writer.pricing,
          f.runtime,
          f.audit,
          f.outbox,
          f.idempotency,
          f.adapter,
          f.reservations,
          approvals,
        ),
        prepared = await f.applied({ price: '7.00', prepareOnly: true });
      const pending = (await confirm.confirm(
        f.cashier,
        randomUUID(),
        prepared.order.id,
        { expected_version: 1, manual_proposal_id: prepared.proposal.id },
        f.context,
      )) as { approval_request_id: string };
      await f.actions.record(f.checker, pending.approval_request_id, randomUUID(), {
        action: 'REJECT',
        expectedVersion: 1,
        comment: 'Keputusan sintetis sesudah upgrade',
      });
      expect(
        await approvals.recover(
          f.cashier,
          randomUUID(),
          prepared.order.id,
          {
            expected_version: 2,
            approval_request_id: pending.approval_request_id,
            resolution: 'REVISE',
            note: 'Revisi sintetis sesudah upgrade',
          },
          f.context,
        ),
      ).toMatchObject({ status: 'RETURNED', version_no: 3 });
      proof.checks.push('POST_UPGRADE_CANONICAL_G2_REJECT_REVISE');
      proof.result = 'PASS';
    } finally {
      await db.destroy();
      await writeFile(
        join(output, 'sales-order-approval-upgrade-proof.json'),
        JSON.stringify(proof, null, 2),
      );
    }
  }, 90000);
});
