import 'reflect-metadata';
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createPool, createDatabase, runDatabaseRelease } from '@tbpsr/database';
import { sql } from 'kysely';
import { describe, it, expect } from 'vitest';
import { salesConfirmManualFixture } from '../helpers/sales-confirm-manual.fixture.js';
import { StockTransferService } from '../../src/modules/inventory/stock-transfer.service.js';
import { StockTransferApprovalAdapter } from '../../src/modules/inventory/stock-transfer-approval.adapter.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { SalesReservationPolicyService } from '../../src/modules/sales/sales-reservation-policy.service.js';
import { SalesReservationPolicyApprovalAdapter } from '../../src/modules/sales/sales-reservation-policy-approval.adapter.js';
import { SalesStockReservationService } from '../../src/modules/sales/sales-stock-reservation.service.js';
import { SalesConfirmService } from '../../src/modules/sales/sales-confirm.service.js';
import { SalesCancelService } from '../../src/modules/sales/sales-cancel.service.js';
const stringId = (v: unknown) => {
  if (typeof v !== 'string') throw Error('ID fixture harus berupa string canonical.');
  return v;
};

describe.skipIf(!process.env.LOCAL024_RUN)('L025-RSV-01/02 upgrade dan race Sales/transfer', () => {
  it('42 ke 44 mempertahankan histori; maker-checker transfer berebut stok dengan delivery', async () => {
    const run = process.env.LOCAL024_RUN!,
      output = process.env.LOCAL024_OUTPUT!,
      address = process.env.PRICING_TEST_DATABASE_URL!;
    const proof = {
      result: 'FAIL',
      checks: [] as string[],
      migrations: [] as { path: string; sha256: string }[],
      races: [] as { sales: string; transfer: string; winner: string }[],
    };
    const url = new URL(address);
    if (
      !/^\d{17}_[a-f0-9]{6}$/.test(run) ||
      process.env.PRICING_TEST_DISPOSABLE !== 'true' ||
      url.hostname !== '127.0.0.1' ||
      url.pathname !== '/pricing_test_local024_' + run ||
      resolve(output) !== resolve(process.cwd(), '.local/local024-native', run)
    )
      throw Error('Target upgrade bukan run sintetis milik tahap ini.');
    const pool = createPool(address),
      db = createDatabase(pool);
    try {
      const marker = await pool.query<{ marker: string }>(
        "SELECT shobj_description(oid,'pg_database') marker FROM pg_database WHERE datname=current_database()",
      );
      expect(JSON.parse(marker.rows[0]!.marker)).toEqual({
        purpose: 'local024-draft-disposable',
        run,
      });
      const directory = join(output, 'migrations-through42');
      await mkdir(directory, { recursive: false });
      for (const name of (await readdir('packages/database/migrations'))
        .filter((n) => /^\d{6}_.*\.sql$/.test(n) && n.slice(0, 6) <= '000042')
        .sort()) {
        const source = join('packages/database/migrations', name),
          target = join(directory, name);
        await copyFile(source, target);
        const bytes = await readFile(source);
        expect(await readFile(target)).toEqual(bytes);
        proof.migrations.push({
          path: source,
          sha256: createHash('sha256').update(bytes).digest('hex'),
        });
      }
      await runDatabaseRelease(pool, directory);
      expect(
        (await sql`SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1`.execute(db))
          .rows[0],
      ).toMatchObject({ version: '000042' });
      const f = await salesConfirmManualFixture(db),
        destinationWarehouse = randomUUID(),
        destinationLocation = randomUUID(),
        transferReason = randomUUID();
      await sql`INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES(${destinationWarehouse},${f.company},${f.branch},'RACE_DEST','Gudang tujuan fixture','{}',${f.actor.userId})`.execute(
        db,
      );
      await sql`INSERT INTO stock_locations(id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by) VALUES(${destinationLocation},${f.company},${f.branch},${destinationWarehouse},'WAREHOUSE','RACE_DEST','Lokasi tujuan fixture',true,${f.actor.userId})`.execute(
        db,
      );
      await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by) VALUES(${transferReason},${f.company},'INVENTORY','RACE_FIXTURE','Alasan transfer sintetis',${f.actor.userId})`.execute(
        db,
      );
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code LIKE 'transfer.%' ON CONFLICT DO NOTHING`.execute(
        db,
      );
      new StockTransferApprovalAdapter(f.registry, f.writer.access).onModuleInit();
      const transfer = new StockTransferService(
        db,
        f.writer.access,
        f.requests,
        new InventoryPostingService(db, f.audit, f.idempotency, f.outbox),
        f.audit,
        f.idempotency,
        f.outbox,
      );
      const policyId = randomUUID();
      await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by) VALUES(${policyId},${f.company},'inventory','inventory.transfer.approve','WAREHOUSE',${f.warehouse},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
        db,
      );
      await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by) VALUES(${randomUUID()},${f.company},${policyId},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
        db,
      );
      const unit = (
        await sql<{
          id: string;
        }>`SELECT id FROM sku_units WHERE company_id=${f.company} AND sku_id=${f.draftSku.id} AND unit_id=${f.draftUnit.id} AND active AND deleted_at IS NULL`.execute(
          db,
        )
      ).rows[0]!.id;
      const requestTransfer = async (qty: string) => {
        const row = await transfer.create(f.actor, randomUUID(), {
          source_warehouse_id: f.warehouse,
          destination_warehouse_id: destinationWarehouse,
          reason_code_id: transferReason,
          lines: [
            {
              sku_id: f.draftSku.id,
              sku_unit_id: unit,
              source_stock_location_id: f.location,
              destination_stock_location_id: destinationLocation,
              quantity: qty,
            },
          ],
        });
        return transfer.request(f.actor, randomUUID(), String(row.id), Number(row.version_no));
      };
      const approveTransfer = async (id: string) =>
        f.actions.record(f.checker, id, randomUUID(), { action: 'APPROVE', expectedVersion: 1 });
      const retained = await requestTransfer('2.0000');
      await approveTransfer(stringId(retained.approval_request_id));
      const sales = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
      const tables = (
        await sql<{
          table_name: string;
        }>`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`.execute(
          db,
        )
      ).rows.map((r) => r.table_name);
      const newColumns = [
        'sales_order_id',
        'sales_order_item_id',
        'reservation_policy_id',
        'expires_at',
        'reservation_txid',
        'source_type',
        'source_id',
        'source_line_id',
      ];
      const snap = async () => {
        const out: Record<string, unknown[]> = {};
        for (const t of tables)
          out[t] = (
            await sql`SELECT to_jsonb(t) row FROM ${sql.table(t)} t ORDER BY to_jsonb(t)::text`.execute(
              db,
            )
          ).rows
            .map((r) => {
              const row = (r as { row: Record<string, unknown> }).row;
              if (t === 'stock_reservations') for (const key of newColumns) delete row[key];
              return row;
            })
            .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
        return out;
      };
      const before = await snap(),
        upgrade = await runDatabaseRelease(pool);
      expect(upgrade.applied).toEqual([
        '000043_sales_reservation_policy.sql',
        '000044_sales_delivery_reservation.sql',
      ]);
      const after = await snap();
      for (const t of tables.filter((t) => !['schema_migrations', 'permissions'].includes(t)))
        expect(after[t], t).toEqual(before[t]);
      expect(after.permissions).toEqual(expect.arrayContaining(before.permissions!));
      expect(after.permissions!.length - before.permissions!.length).toBe(2);
      expect((await f.reader.detail(f.cashier, sales.id)).status).toBe('DRAFT');
      const retainedRows = (
        await sql`SELECT to_jsonb(r) row FROM stock_reservations r WHERE stock_transfer_id=${retained.id}`.execute(
          db,
        )
      ).rows;
      expect(retainedRows).toHaveLength(1);
      expect((retainedRows[0] as { row: unknown }).row).toMatchObject({
        source_type: 'STOCK_TRANSFER',
        source_id: retained.id,
        sales_order_id: null,
        expires_at: null,
        reservation_policy_id: null,
      });
      proof.checks.push('UPGRADE_42_TO_44_OLD_92_TABLES_AND_TRANSFER_HISTORY_PRESERVED');
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code='sales.reservation.configure' ON CONFLICT DO NOTHING`.execute(
        db,
      );
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code='sales.order.cancel' ON CONFLICT DO NOTHING`.execute(
        db,
      );
      const cancelReason = randomUUID();
      await sql`INSERT INTO reason_codes(id,company_id,module,code,name,requires_note,created_by) VALUES(${cancelReason},${f.company},'sales.cancel','RACE_CANCEL','Pembatalan sintetis',true,${f.actor.userId})`.execute(
        db,
      );
      const policies = new SalesReservationPolicyService(db, f.service, f.runtime);
      new SalesReservationPolicyApprovalAdapter(f.registry, policies).onModuleInit();
      const id = randomUUID();
      await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by) VALUES(${id},${f.company},'sales','sales.reservation_policy.activate','COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
        db,
      );
      await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by) VALUES(${randomUUID()},${f.company},${id},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
        db,
      );
      const effective = new Date(Date.now() + 2000).toISOString(),
        row = await policies.create(f.actor, randomUUID(), {
          scope_type: 'COMPANY',
          scope_id: f.company,
          timing: 'ON_CONFIRM',
          expiry_mode: 'MANUAL_RELEASE',
          expiry_seconds: null,
          effective_from: effective,
          effective_to: null,
          reason: 'Data uji sintetis L025-RSV-02',
        });
      const req = await policies.propose(
        f.actor,
        randomUUID(),
        row.id,
        1,
        true,
        'Aktivasi fixture race',
        f.requests,
      );
      await f.actions.record(f.checker, req.id, randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
      });
      const wait = new Date(effective).getTime() - Date.now() + 25;
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const reservations = new SalesStockReservationService(policies),
        confirm = new SalesConfirmService(
          db,
          f.writer.pricing,
          f.runtime,
          f.audit,
          f.outbox,
          f.idempotency,
          f.adapter,
          reservations,
        ),
        cancel = new SalesCancelService(
          db,
          f.writer.access,
          f.runtime,
          f.audit,
          f.outbox,
          f.idempotency,
          reservations,
        );
      for (let round = 0; round < 3; round++) {
        const order = await f.writer.create(
            f.cashier,
            randomUUID(),
            f.draftInput({
              fulfillment_type: 'DELIVERY',
              items: [{ sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '6.0000' }],
            }),
            f.context,
          ),
          requested = await requestTransfer('6.0000');
        const result = await Promise.allSettled([
          confirm.confirm(f.cashier, randomUUID(), order.id, { expected_version: 1 }, f.context),
          approveTransfer(stringId(requested.approval_request_id)),
        ]);
        expect(result.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(result.filter((r) => r.status === 'rejected')).toHaveLength(1);
        expect(
          (
            await sql`SELECT qty_balance::text,reserved_qty::text,available_qty::text FROM stock_balances WHERE company_id=${f.company} AND sku_id=${f.draftSku.id} AND stock_location_id=${f.location}`.execute(
              db,
            )
          ).rows[0],
        ).toEqual({ qty_balance: '10.0000', reserved_qty: '8.0000', available_qty: '2.0000' });
        if (result[0].status === 'fulfilled')
          await cancel.cancel(
            f.cashier,
            randomUUID(),
            order.id,
            {
              expected_version: 2,
              reason_code_id: cancelReason,
              note: 'Pelepasan sintetis pemenang race',
            },
            f.context,
          );
        else {
          const winner = await transfer.detail(f.actor, String(requested.id));
          await transfer.cancel(
            f.actor,
            randomUUID(),
            String(winner.id),
            Number(winner.version_no),
          );
        }
        expect(
          (
            await sql`SELECT to_jsonb(r) row FROM stock_reservations r WHERE stock_transfer_id=${retained.id}`.execute(
              db,
            )
          ).rows,
        ).toEqual(retainedRows);
        expect(
          (
            await sql`SELECT qty_balance::text,reserved_qty::text,available_qty::text FROM stock_balances WHERE company_id=${f.company} AND sku_id=${f.draftSku.id} AND stock_location_id=${f.location}`.execute(
              db,
            )
          ).rows[0],
        ).toEqual({ qty_balance: '10.0000', reserved_qty: '2.0000', available_qty: '8.0000' });
        proof.races.push({
          sales: order.id,
          transfer: String(requested.id),
          winner: result[0].status === 'fulfilled' ? 'SALES_ORDER' : 'STOCK_TRANSFER',
        });
      }
      const isolatedOrder = await f.writer.create(
        f.cashier,
        randomUUID(),
        f.draftInput({ fulfillment_type: 'DELIVERY' }),
        f.context,
      );
      await confirm.confirm(
        f.cashier,
        randomUUID(),
        isolatedOrder.id,
        { expected_version: 1 },
        f.context,
      );
      const salesRows = (
        await sql`SELECT to_jsonb(r) row FROM stock_reservations r WHERE sales_order_id=${isolatedOrder.id}`.execute(
          db,
        )
      ).rows;
      const extraTransfer = await requestTransfer('2.0000');
      await approveTransfer(stringId(extraTransfer.approval_request_id));
      const extraView = await transfer.detail(f.actor, String(extraTransfer.id));
      await transfer.cancel(
        f.actor,
        randomUUID(),
        String(extraView.id),
        Number(extraView.version_no),
      );
      expect(
        (
          await sql`SELECT to_jsonb(r) row FROM stock_reservations r WHERE sales_order_id=${isolatedOrder.id}`.execute(
            db,
          )
        ).rows,
      ).toEqual(salesRows);
      await cancel.cancel(
        f.cashier,
        randomUUID(),
        isolatedOrder.id,
        {
          expected_version: 2,
          reason_code_id: cancelReason,
          note: 'Pelepasan Sales mempertahankan transfer',
        },
        f.context,
      );
      expect(
        (
          await sql`SELECT to_jsonb(r) row FROM stock_reservations r WHERE stock_transfer_id=${retained.id}`.execute(
            db,
          )
        ).rows,
      ).toEqual(retainedRows);
      proof.checks.push('BOTH_CANCELLATION_COMMANDS_PRESERVE_OTHER_SOURCE_RESERVATIONS');
      proof.checks.push(
        'THREE_REAL_CANONICAL_TRANSFER_APPROVAL_VS_SALES_CONFIRM_RACES_NO_OVERSELL',
      );
      proof.checks.push('CANCEL_WINNER_PRESERVES_PREEXISTING_TRANSFER_RESERVATION');
      proof.result = 'PASS';
    } finally {
      await db.destroy();
      await writeFile(
        join(output, 'sales-reservation-upgrade-race-proof.json'),
        JSON.stringify(proof, null, 2),
      );
    }
  }, 90000);
});
