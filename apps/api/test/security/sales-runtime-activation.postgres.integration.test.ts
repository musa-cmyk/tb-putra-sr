import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricingFixture, pricingPostgres } from '../helpers/pricing.fixture.js';
import {
  SalesRuntimeActivationService,
  SALES_RUNTIME_ACTIVATE,
  SALES_RUNTIME_DEACTIVATE,
} from '../../src/modules/sales/sales-runtime-activation.service.js';
import { SalesRuntimeActivationAdapter } from '../../src/modules/sales/sales-runtime-activation.adapter.js';

// SIP-05 stage 1: business sales runtime is opened only through an independent F0-B approval.
describe.skipIf(process.env.RUN_POSTGRES_INTEGRATION !== 'true')(
  'SIP-05 aktivasi penjualan usaha lewat persetujuan',
  () => {
    let pg: Awaited<ReturnType<typeof pricingPostgres>>,
      f: Awaited<ReturnType<typeof pricingFixture>>,
      service: SalesRuntimeActivationService;
    const input = (changes: Record<string, unknown> = {}) => ({
      mode: 'LIVE',
      calculation_profile: 'NO_TAX_ROUND_100',
      order_prefix: 'SO',
      invoice_prefix: 'INV',
      effective_from: new Date(Date.now() + 2000).toISOString(),
      reason: 'Mulai memakai penjualan di toko',
      ...changes,
    });
    const rows = async () =>
      (
        await sql`SELECT to_jsonb(a) r FROM sales_runtime_activations a WHERE company_id=${f.company} ORDER BY id`.execute(
          f.db,
        )
      ).rows;
    const current = () => f.db.transaction().execute((trx) => service.current(trx, f.company));
    const propose = (id: string, version: number, target: boolean) =>
      service.propose(f.actor, randomUUID(), id, version, target, 'Pengajuan Owner', f.requests);
    const approve = (requestId: string, actor = f.checker) =>
      f.actions.record(actor, requestId, randomUUID(), { action: 'APPROVE', expectedVersion: 1 });

    beforeAll(async () => {
      pg = await pricingPostgres();
      f = await pricingFixture(pg.database);
      service = new SalesRuntimeActivationService(f.db, f.service);
      new SalesRuntimeActivationAdapter(f.registry, service).onModuleInit();
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions
        WHERE code='sales.runtime.configure'`.execute(f.db);
      for (const action of [SALES_RUNTIME_ACTIVATE, SALES_RUNTIME_DEACTIVATE]) {
        const id = randomUUID();
        await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
          VALUES(${id},${f.company},'sales',${action},'COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
          f.db,
        );
        await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
          VALUES(${randomUUID()},${f.company},${id},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
          f.db,
        );
      }
    }, 60000);
    afterAll(async () => {
      await pg?.close();
    });

    it('01 katalog memuat izin dasar Sales dan izin aktivasi tanpa grant otomatis', async () => {
      const codes = (
        await sql<{
          code: string;
        }>`SELECT code FROM permissions WHERE code IN ('sales.runtime.configure','sales.order.read','sales.order.create','sales.order.update') ORDER BY code`.execute(
          f.db,
        )
      ).rows.map((r) => r.code);
      expect(codes).toEqual([
        'sales.order.create',
        'sales.order.read',
        'sales.order.update',
        'sales.runtime.configure',
      ]);
      expect(await current()).toBeNull();
    });

    it('02 tanpa izin, berlaku surut, atau awalan sama ditolak tanpa efek', async () => {
      const before = await rows();
      await expect(service.create(f.noPermission, randomUUID(), input())).rejects.toMatchObject({
        status: 403,
      });
      await expect(
        service.create(
          f.actor,
          randomUUID(),
          input({ effective_from: new Date(Date.now() - 60000).toISOString() }),
        ),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      await expect(
        service.create(f.actor, randomUUID(), input({ invoice_prefix: 'SO' })),
      ).rejects.toThrow();
      await expect(
        service.create(f.actor, randomUUID(), input({ calculation_profile: 'DEMO' })),
      ).rejects.toThrow();
      expect(await rows()).toEqual(before);
    });

    it('03 pembuat tidak dapat menyetujui sendiri; pemeriksa independen mengaktifkan', async () => {
      const key = randomUUID(),
        body = input();
      const draft = await service.create(f.actor, key, body);
      expect(await service.create(f.actor, key, body)).toEqual(draft);
      expect(draft).toMatchObject({ active: false, version_no: 1 });
      expect(await current()).toBeNull();
      const request = (await propose(draft.id, 1, true)) as { id: string; status: string };
      expect(request.status).toBe('PENDING');
      expect(await current()).toBeNull();
      await expect(approve(request.id, f.actor)).rejects.toMatchObject({ status: 403 });
      await approve(request.id);
      const row = await f.db.transaction().execute((trx) => service.row(trx, f.actor, draft.id));
      expect(row).toMatchObject({ active: true, version_no: 2, approval_request_id: request.id });
      await new Promise((done) => setTimeout(done, 2100));
      expect(await current()).toMatchObject({
        id: draft.id,
        calculation_profile: 'NO_TAX_ROUND_100',
        order_prefix: 'SO',
        invoice_prefix: 'INV',
      });
    }, 30000);

    it('04 database menolak aktivasi tanpa persetujuan, ubah nilai, dan hapus riwayat', async () => {
      const draft = await service.create(f.actor, randomUUID(), input({ order_prefix: 'PJ' }));
      for (const statement of [
        sql`UPDATE sales_runtime_activations SET active=true,version_no=2 WHERE id=${draft.id}`,
        sql`UPDATE sales_runtime_activations SET order_prefix='XX' WHERE id=${draft.id}`,
        sql`DELETE FROM sales_runtime_activations WHERE id=${draft.id}`,
        sql`TRUNCATE sales_runtime_activations`,
        sql`INSERT INTO sales_runtime_activations(id,company_id,mode,calculation_profile,order_prefix,invoice_prefix,effective_from,active,reason,created_by)
          VALUES(${randomUUID()},${f.company},'LIVE','NO_TAX_ROUND_100','SO','INV',now(),true,'x',${f.actor.userId})`,
      ])
        await expect(statement.execute(f.db)).rejects.toMatchObject({ code: '23514' });
    });

    it('DB-MARKER-01 komentar database berupa teks biasa (Supabase) tidak mematahkan penanda runtime', async () => {
      const row = (
        await sql<{
          name: string;
          marker: string | null;
        }>`SELECT current_database() name, shobj_description(oid,'pg_database') marker FROM pg_database WHERE datname=current_database()`.execute(
          f.db,
        )
      ).rows[0]!;
      const read = async () =>
        (
          await sql<{
            marker: unknown;
            permitted: boolean;
          }>`SELECT tbpsr_database_marker() marker, sales_runtime_permitted(${f.company}::uuid) permitted`.execute(
            f.db,
          )
        ).rows[0]!;
      const before = await read();
      try {
        // Only this run's disposable database; restored exactly in finally.
        await sql`COMMENT ON DATABASE ${sql.id(row.name)} IS ${sql.lit('default administrative connection database')}`.execute(
          f.db,
        );
        const plain = await read();
        expect(plain.marker).toBeNull();
        expect(typeof plain.permitted).toBe('boolean');
        await sql`COMMENT ON DATABASE ${sql.id(row.name)} IS ${sql.lit('{ invalid-json')}`.execute(
          f.db,
        );
        expect((await read()).marker).toBeNull();
      } finally {
        await sql`COMMENT ON DATABASE ${sql.id(row.name)} IS ${row.marker === null ? sql`NULL` : sql.lit(row.marker)}`.execute(
          f.db,
        );
      }
      expect(await read()).toEqual(before);
      const sources = (
        await sql<{
          n: string;
        }>`SELECT count(*)::text n FROM pg_proc WHERE prosrc LIKE ${"%shobj_description(oid,'pg_database')::jsonb%"}`.execute(
          f.db,
        )
      ).rows[0]!.n;
      expect(sources).toBe('0');
    });

    it('05 aktivasi kedua ditolak selama yang lama aktif; penonaktifan juga lewat pemeriksa', async () => {
      const active = (await current())!;
      const second = await service.create(f.actor, randomUUID(), input({ order_prefix: 'PO' }));
      await expect(propose(second.id, 1, true)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      const off = (await propose(active.id, active.version_no, false)) as { id: string };
      expect(await current()).not.toBeNull();
      await approve(off.id);
      expect(await current()).toBeNull();
      // A deactivated activation is history; it cannot be switched back on.
      await expect(propose(active.id, active.version_no + 1, true)).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
      });
      const on = (await propose(second.id, 1, true)) as { id: string };
      // The admin list shows the open request before the checker decides.
      expect((await service.list(f.actor)).find((r) => r.id === second.id)).toMatchObject({
        active: false,
        live: false,
        pending_request: { id: on.id, action_code: SALES_RUNTIME_ACTIVATE },
      });
      await approve(on.id);
      await new Promise((done) => setTimeout(done, 2100));
      expect(await current()).toMatchObject({ id: second.id, order_prefix: 'PO' });
      const list = await service.list(f.actor);
      expect(list.filter((r) => r.live).map((r) => r.id)).toEqual([second.id]);
      expect(list.find((r) => r.id === active.id)).toMatchObject({
        active: false,
        live: false,
        pending_request: null,
      });
      expect(list.every((r, i) => i === 0 || list[i - 1]!.id !== r.id)).toBe(true);
      // Reading the list needs the configure permission too.
      await expect(service.list(f.checker)).rejects.toMatchObject({ status: 403 });
    }, 30000);
  },
);
