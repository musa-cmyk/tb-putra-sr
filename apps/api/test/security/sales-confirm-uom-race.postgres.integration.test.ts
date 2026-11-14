import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { describe, it, expect, vi } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesRegisteredCashFixture } from '../helpers/sales-registered-cash.fixture.js';
import { ReferenceMasterService } from '../../src/modules/reference-master/reference-master.service.js';
import { SkuUnitConversionService } from '../../src/modules/reference-master/sku-unit-conversion.service.js';
import {
  SkuUnitApprovalAdapter,
  SKU_UNIT_CREATE_ACTION,
  SKU_UNIT_SUPERSEDE_ACTION,
} from '../../src/modules/reference-master/sku-unit-approval.adapter.js';

describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL025-P6 UOM canonical bersamaan', () => {
  it('revisi UOM melalui checker independen menahan confirm stale tanpa mencampur konversi', async () => {
    const pg = await local024Postgres(),
      proof = {
        result: 'FAIL',
        checks: [] as string[],
        blocking: [] as number[],
        syntheticOnly: true,
      };
    let release!: () => void, entered!: () => void;
    const resume = new Promise<void>((done) => {
        release = done;
      }),
      ready = new Promise<void>((done) => {
        entered = done;
      });
    let restore: (() => void) | undefined,
      source: Promise<unknown> | undefined,
      command: Promise<unknown> | undefined;
    try {
      const f = await salesRegisteredCashFixture(pg.database);
      await f.db.transaction().execute((trx) => f.runtime.assert(trx));
      // Semua grant/policy hanya dataset disposable, bukan perubahan izin usaha.
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code IN('master.sku_unit.create','master.sku_unit.update') ON CONFLICT DO NOTHING`.execute(
        f.db,
      );
      new SkuUnitApprovalAdapter(f.registry).onModuleInit();
      const conversions = new SkuUnitConversionService(f.db, f.requests);
      for (const action of [SKU_UNIT_CREATE_ACTION, SKU_UNIT_SUPERSEDE_ACTION]) {
        const id = randomUUID();
        await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by) VALUES(${id},${f.company},'master',${action},'COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
          f.db,
        );
        await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by) VALUES(${randomUUID()},${f.company},${id},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
          f.db,
        );
      }
      const reference = new ReferenceMasterService(f.db, f.audit, f.idempotency, f.outbox),
        unit = await reference.create('unit', f.actor, randomUUID(), {
          code: 'UOM-RACE',
          name: 'Bundel konversi sintetis',
          dimension: 'LENGTH',
          decimal_scale: 4,
        }),
        from = new Date(Date.now() + 5000).toISOString();
      const created = await conversions.proposeCreate(f.actor, randomUUID(), f.draftSku.id, {
        unit_id: unit.id,
        conversion_to_base: '2.00000000',
        allow_sales: true,
        allow_purchase: true,
        effective_from: from,
        effective_to: null,
        expected_version: 1,
      });
      await f.actions.record(f.checker, created.id, randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
      });
      const price = await f.service.save(
          f.actor,
          randomUUID(),
          f.itemInput({
            sku_id: f.draftSku.id,
            unit_id: unit.id,
            selling_price: '20.00',
            minimum_price: '18.00',
            effective_from: from,
            effective_to: null,
          }),
          undefined,
          undefined,
          f.list.id,
        ),
        priceRequest = await f.propose(price);
      await f.actions.record(f.checker, priceRequest.id, randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
      });
      let wait = new Date(from).getTime() - Date.now() + 25;
      if (wait > 0) await new Promise((done) => setTimeout(done, wait));
      const order = await f.writer.create(
        f.cashier,
        randomUUID(),
        f.draftInput({ items: [{ sku_id: f.draftSku.id, unit_id: unit.id, qty: '1.0000' }] }),
        f.context,
      );
      const prior = (
        await sql<{
          id: string;
          revision_no: number;
        }>`SELECT id,revision_no FROM sku_units WHERE sku_id=${f.draftSku.id} AND unit_id=${unit.id} AND effective_to IS NULL`.execute(
          f.db,
        )
      ).rows[0]!;
      expect(prior.revision_no).toBe(1);
      proof.checks.push('ALTERNATE_UNIT_AND_PRICE_CANONICAL_INDEPENDENT_APPROVAL');
      const effective = new Date(Date.now() + 5000).toISOString(),
        request = await conversions.proposeSupersede(f.actor, randomUUID(), prior.id, {
          conversion_to_base: '3.00000000',
          allow_sales: true,
          allow_purchase: true,
          effective_from: effective,
          effective_to: null,
          expected_version: 2,
        });
      const sales = async () => ({
        order: (
          await sql`SELECT to_jsonb(o) row FROM sales_orders o WHERE id=${order.id}`.execute(f.db)
        ).rows,
        lines: (
          await sql`SELECT to_jsonb(l) row FROM sales_order_items l WHERE sales_order_id=${order.id} ORDER BY id`.execute(
            f.db,
          )
        ).rows,
        witness: (
          await sql`SELECT id FROM sales_order_confirmations WHERE sales_order_id=${order.id}`.execute(
            f.db,
          )
        ).rows,
        reservations: (
          await sql`SELECT id FROM stock_reservations WHERE sales_order_id=${order.id}`.execute(
            f.db,
          )
        ).rows,
        audits: (
          await sql`SELECT id FROM audit_logs WHERE entity_id=${order.id} ORDER BY id`.execute(f.db)
        ).rows,
        events: (
          await sql`SELECT id FROM outbox_events WHERE aggregate_id=${order.id} ORDER BY id`.execute(
            f.db,
          )
        ).rows,
      });
      const before = await sales(),
        original = f.audit.append.bind(f.audit);
      let pid = 0,
        used = false;
      const spy = vi.spyOn(f.audit, 'append').mockImplementation(async (trx, input) => {
        const id = await original(trx, input);
        if (!used && input.entityId === f.draftSku.id) {
          used = true;
          pid = (await sql<{ pid: number }>`SELECT pg_backend_pid() pid`.execute(trx)).rows[0]!.pid;
          entered();
          await resume;
        }
        return id;
      });
      restore = () => spy.mockRestore();
      source = f.actions.record(f.checker, request.id, randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
      });
      const sourceResult = source.then(
        () => ({ ok: true }),
        (e) => ({ ok: false, error: e as unknown }),
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          ready,
          new Promise<never>((_, fail) => {
            timer = setTimeout(() => fail(Error('Barrier UOM belum dicapai')), 7000);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
      command = f.deliveryConfirm.confirm(
        f.cashier,
        randomUUID(),
        order.id,
        { expected_version: 1 },
        f.context,
      );
      const result = command.then(
        (value) => ({ ok: true as const, value }),
        (error) => ({ ok: false as const, error: error as { code: string } }),
      );
      const deadline = Date.now() + 7000;
      for (;;) {
        const blocked = (
          await sql<{
            pid: number;
          }>`SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND ${pid}::integer=ANY(pg_blocking_pids(pid))`.execute(
            f.db,
          )
        ).rows;
        if (blocked.length) {
          proof.blocking = blocked.map((r) => r.pid);
          break;
        }
        if (Date.now() > deadline) throw Error('Wait UOM tidak terbukti');
        await new Promise((done) => setTimeout(done, 25));
      }
      release();
      expect((await sourceResult).ok).toBe(true);
      const outcome = await result;
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.error.code).toBe('VERSION_CONFLICT');
      expect(await sales()).toEqual(before);
      proof.checks.push('UOM_SUPERSESSION_CONCURRENT_CONFIRM_CONFLICT_NO_PARTIAL_EFFECT');
      wait = new Date(effective).getTime() - Date.now() + 25;
      if (wait > 0) await new Promise((done) => setTimeout(done, wait));
      await expect(
        f.deliveryConfirm.confirm(
          f.cashier,
          randomUUID(),
          order.id,
          { expected_version: 1 },
          f.context,
        ),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
      expect(await sales()).toEqual(before);
      const current = (
        await sql<{
          revision_no: number;
          conversion_to_base: string;
        }>`SELECT revision_no,conversion_to_base::text FROM sku_units WHERE sku_id=${f.draftSku.id} AND unit_id=${unit.id} AND active AND effective_from<=clock_timestamp() AND (effective_to IS NULL OR effective_to>clock_timestamp())`.execute(
          f.db,
        )
      ).rows;
      expect(current).toEqual([{ revision_no: 2, conversion_to_base: '3.00000000' }]);
      proof.checks.push('EFFECTIVE_REVISION_CHANGES_WITHOUT_REWRITING_OLD_ORDER');
      proof.result = 'PASS';
    } finally {
      release?.();
      await source?.catch(() => undefined);
      await command?.catch(() => undefined);
      restore?.();
      await pg.close();
      await writeFile(
        join(process.env.LOCAL024_OUTPUT!, 'sales-confirm-uom-race-proof.json'),
        JSON.stringify(proof, null, 2),
      );
    }
  }, 60000);
});
