import 'reflect-metadata';
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPool, createDatabase, runDatabaseRelease, verifyMigrations } from '@tbpsr/database';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { customerFixture } from '../helpers/customer.fixture.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { StockFilesRuntime } from '../../src/modules/stock-demo-report/stock-files.runtime.js';
import { StockReportService } from '../../src/modules/stock-demo-report/stock-report.service.js';
import {
  STOCK_REPORT,
  checkedStockSnapshot,
  scaled,
} from '../../src/modules/stock-demo-report/stock-report.schemas.js';
import { AppError } from '../../src/common/contracts.js';
describe.skipIf(process.env.TBPSR_STOCK_NATIVE !== 'true')(
  'RPT-STK native disposable; scanner nyata hanya gate positif',
  () => {
    let db: ReturnType<typeof createDatabase>,
      f: Pick<
        Awaited<ReturnType<typeof customerFixture>>,
        'company' | 'role' | 'actor' | 'noPermission' | 'branchOnly' | 'audit' | 'outbox'
      >,
      service: StockReportService,
      files: StockFilesRuntime,
      posting: InventoryPostingService;
    let branch = randomUUID(),
      warehouse = randomUUID(),
      location = randomUUID(),
      otherBranch = randomUUID(),
      otherWarehouse = randomUUID(),
      otherLocation = randomUUID(),
      transit = randomUUID();
    const category = randomUUID(),
      unit = randomUUID(),
      unit2 = randomUUID();
    const reason = randomUUID();
    const skus: { id: string; unit: string }[] = [],
      codes = ['report.read', 'report.generate', 'attachment.read', 'inventory.balance.read'];
    let frozenId: string | undefined, attachment: string | undefined;
    const input = (extra: Record<string, unknown> = {}) => ({
      report_code: STOCK_REPORT,
      format: 'CSV',
      parameters_json: {
        definition_version: 1,
        warehouse_id: warehouse,
        include_zero: true,
        ...extra,
      },
    });
    const make = (runtime = files, audit = f.audit, outbox = f.outbox) =>
      new StockReportService(
        db,
        new AccessPolicyService(db),
        audit,
        outbox,
        new IdempotencyService(),
        runtime,
      );
    const queue = async (
      extra: Record<string, unknown> = {},
      key = randomUUID(),
      actor = f.actor,
    ) => service.request(actor, key, input(extra));
    const snap = async (id: string) =>
      checkedStockSnapshot(
        (
          await sql<{
            source_snapshot_json: unknown;
          }>`SELECT source_snapshot_json FROM report_jobs WHERE id=${id}::uuid`.execute(db)
        ).rows[0]!.source_snapshot_json,
      );
    const deny = async (scope: string, id: string) => {
      await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.actor.userId},${scope},${id},'DENY',${f.actor.userId})`.execute(
        db,
      );
    };
    const clearDeny = async () => {
      await sql`DELETE FROM user_scopes WHERE company_id=${f.company} AND user_id=${f.actor.userId} AND effect='DENY'`.execute(
        db,
      );
    };
    const permission = async (code: string, effect: string) => {
      await sql`UPDATE role_permissions SET effect=${effect} WHERE company_id=${f.company} AND role_id=${f.role} AND permission_id=(SELECT id FROM permissions WHERE code=${code})`.execute(
        db,
      );
    };
    async function counts() {
      return (
        await sql<{
          jobs: string;
          attachments: string;
          keys: string;
        }>`SELECT (SELECT count(*) FROM report_jobs WHERE company_id=${f.company})::text jobs,(SELECT count(*) FROM attachments WHERE company_id=${f.company})::text attachments,(SELECT count(*) FROM idempotency_keys WHERE company_id=${f.company})::text keys`.execute(
          db,
        )
      ).rows[0];
    }
    async function movement(
      i: number,
      quantity: string,
      kind: 'PURCHASE_RECEIPT' | 'OPENING_BALANCE' | 'STOCK_ADJUSTMENT' = 'PURCHASE_RECEIPT',
      loc = location,
    ) {
      return posting.post(f.actor, randomUUID(), {
        posting_type: kind,
        movement_type: kind === 'STOCK_ADJUSTMENT' ? 'ADJUSTMENT_OUT' : kind,
        stock_location_id: loc,
        sku_id: skus[i]!.id,
        sku_unit_id: skus[i]!.unit,
        quantity,
        occurred_at: new Date().toISOString(),
        reference_type: 'DEMO_STOCK',
        reference_id: randomUUID(),
        ...(kind !== 'PURCHASE_RECEIPT' ? { reason_code_id: reason } : {}),
        ...(kind === 'OPENING_BALANCE' ? { source_system: 'DEMO', external_id: randomUUID() } : {}),
      });
    }
    beforeAll(async () => {
      const url = new URL(process.env.DATABASE_URL ?? 'https://invalid');
      if (
        url.hostname !== '127.0.0.1' ||
        url.pathname !== '/tbpsr_demo_stock_' + process.env.TBPSR_DEMO_STOCK_RUN
      )
        throw Error('Cible stok disposable tidak cocok');
      const pool = createPool(url.toString(), { max: 3 });
      db = createDatabase(pool);
      const identity = await pool.query<{ name: string; version: string }>(
        "SELECT current_database() name,current_setting('server_version') version",
      );
      expect(identity.rows[0].name).toBe(url.pathname.slice(1));
      expect(identity.rows[0].version).toMatch(/^17\.9/);
      await runDatabaseRelease(pool);
      await verifyMigrations(pool);
      if (process.env.TBPSR_STOCK_RESUME === 'true') {
        const completed = (
          await sql<{
            id: string;
            company_id: string;
            requested_by: string;
            request_session_id: string;
            request_security_epoch: number;
          }>`SELECT id,company_id,requested_by,request_session_id,request_security_epoch FROM report_jobs WHERE report_code=${STOCK_REPORT} AND status='COMPLETED' ORDER BY created_at LIMIT 1`.execute(
            db,
          )
        ).rows[0];
        if (!completed) throw Error('Bukti native positif retained belum ada');
        const company = completed.company_id;
        const role = (
          await sql<{
            id: string;
          }>`SELECT id FROM roles WHERE company_id=${company} AND code='CUSTOMER_TEST'`.execute(db)
        ).rows[0]!.id;
        const users = (
          await sql<{
            user_id: string;
            session_id: string;
            security_epoch: number;
          }>`SELECT u.id user_id,s.id session_id,s.security_epoch FROM users u JOIN user_sessions s ON s.company_id=u.company_id AND s.user_id=u.id WHERE u.company_id=${company} ORDER BY u.created_at`.execute(
            db,
          )
        ).rows;
        const actor = {
          companyId: company,
          userId: completed.requested_by,
          sessionId: completed.request_session_id,
          securityEpoch: completed.request_security_epoch,
          requestId: randomUUID(),
        };
        const other = users
          .filter((u) => u.user_id !== actor.userId)
          .map((u) => ({
            ...actor,
            userId: u.user_id,
            sessionId: u.session_id,
            securityEpoch: u.security_epoch,
          }));
        f = {
          company,
          role,
          actor,
          noPermission: other[0]!,
          branchOnly: other[1]!,
          audit: new AuditService(),
          outbox: new OutboxService(),
        };
        const locs = (
          await sql<{
            id: string;
            branch_id: string | null;
            warehouse_id: string | null;
            code: string;
          }>`SELECT id,branch_id,warehouse_id,code FROM stock_locations WHERE company_id=${company}`.execute(
            db,
          )
        ).rows;
        const a = locs.find((l) => l.code === 'A')!,
          b = locs.find((l) => l.code === 'B')!;
        branch = a.branch_id!;
        warehouse = a.warehouse_id!;
        location = a.id;
        otherBranch = b.branch_id!;
        otherWarehouse = b.warehouse_id!;
        otherLocation = b.id;
        transit = locs.find((l) => l.code === 'TRANSIT')!.id;
        const records = (
          await sql<{
            id: string;
            unit: string;
          }>`SELECT s.id,u.id unit FROM product_skus s JOIN sku_units u ON u.company_id=s.company_id AND u.sku_id=s.id AND u.conversion_to_base=1 WHERE s.company_id=${company} ORDER BY s.sku`.execute(
            db,
          )
        ).rows;
        skus.push(...records);
        posting = new InventoryPostingService(db, f.audit, new IdempotencyService(), f.outbox);
        files = new StockFilesRuntime();
        service = make();
        service.runReport = async () => {};
        frozenId = completed.id;
        attachment = (await service.read(f.actor, frozenId)).output_attachment_id!;
        await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by) VALUES(${reason},${f.company},'INVENTORY',${'RPT' + reason.slice(0, 7)},'Alasan fixture laporan stok',${f.actor.userId})`.execute(
          db,
        );
        return;
      }
      f = await customerFixture(db);
      await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by) VALUES(${reason},${f.company},'INVENTORY',${'RPT' + reason.slice(0, 7)},'Alasan fixture laporan stok',${f.actor.userId})`.execute(
        db,
      );
      for (const code of codes) {
        await sql`INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES(${randomUUID()},${code},${code.split('.')[0]},${code.split('.').at(-1)},'Fixture stok sintetis',true) ON CONFLICT(code) DO NOTHING`.execute(
          db,
        );
        await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code=${code} ON CONFLICT DO NOTHING`.execute(
          db,
        );
      }
      for (const [b, w, l, n] of [
        [branch, warehouse, location, 'A'],
        [otherBranch, otherWarehouse, otherLocation, 'B'],
      ]) {
        await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES(${b!},${f.company},${n!},'Cabang sintetis','{}',${f.actor.userId})`.execute(
          db,
        );
        await sql`INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES(${w!},${f.company},${b!},${n!},'Gudang sintetis','{}',${f.actor.userId})`.execute(
          db,
        );
        await sql`INSERT INTO stock_locations(id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by) VALUES(${l!},${f.company},${b!},${w!},'WAREHOUSE',${n!},'Lokasi sintetis',true,${f.actor.userId})`.execute(
          db,
        );
      }
      await sql`INSERT INTO stock_locations(id,company_id,location_type,code,name,sellable,created_by) VALUES(${transit},${f.company},'IN_TRANSIT','TRANSIT','Transit sintetis',false,${f.actor.userId})`.execute(
        db,
      );
      await sql`INSERT INTO categories(id,company_id,code,name,created_by) VALUES(${category},${f.company},'STOCK','Kategori sintetis',${f.actor.userId})`.execute(
        db,
      );
      for (const [id, code, dimension] of [
        [unit, 'PCS', 'COUNT'],
        [unit2, 'KG', 'MASS'],
      ])
        await sql`INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by) VALUES(${id!},${f.company},${code!},${'Satuan sintetis ' + code},${dimension!},4,${f.actor.userId})`.execute(
          db,
        );
      posting = new InventoryPostingService(db, f.audit, new IdempotencyService(), f.outbox);
      for (let i = 0; i < 101; i++) {
        const product = randomUUID(),
          sku = randomUUID(),
          skuUnit = randomUUID(),
          u = i === 1 ? unit2 : unit;
        await db.transaction().execute(async (trx) => {
          await sql`INSERT INTO products(id,company_id,code,name,category_id,created_by) VALUES(${product},${f.company},${'STK' + String(i).padStart(3, '0')},${i === 0 ? '=contoh,"nama"\nbaris' : 'Barang sintetis ' + i},${category},${f.actor.userId})`.execute(
            trx,
          );
          await sql`INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by) VALUES(${sku},${f.company},${product},${'STK' + String(i).padStart(3, '0')},${u},${f.actor.userId})`.execute(
            trx,
          );
          await sql`INSERT INTO sku_units(id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by) VALUES(${skuUnit},${f.company},${sku},${u},1,'2026-01-01Z',${f.actor.userId})`.execute(
            trx,
          );
        });
        skus.push({ id: sku, unit: skuUnit });
        if (i < 31) await movement(i, i === 1 ? '2.5000' : '10.0000');
      }
      await movement(0, '1.0000', 'PURCHASE_RECEIPT', otherLocation);
      await movement(1, '1.0000', 'PURCHASE_RECEIPT', transit);
      files = new StockFilesRuntime();
      service = make();
      service.runReport = async () => {}; // Tunda worker fixture; bukan mock CLEAN.
    }, 120000);
    afterAll(async () => {
      if (db) {
        await sql`UPDATE report_jobs SET status='FAILED',completed_at=now(),version_no=version_no+1,error_message='Fixture queue yang tidak memerlukan output' WHERE company_id=${f.company} AND report_code=${STOCK_REPORT} AND status IN('QUEUED','RUNNING')`.execute(
          db,
        );
        await db.destroy();
      }
    });
    it('RPT-STK-AC-001 default/config/code tertutup tanpa write', async () => {
      const before = await counts(),
        env = process.env.TBPSR_DEMO_STOCK_RUN;
      delete process.env.TBPSR_DEMO_STOCK_RUN;
      try {
        const closed = make(new StockFilesRuntime());
        expect(await closed.catalog(f.actor)).toEqual([]);
        await expect(closed.request(f.actor, randomUUID(), input())).rejects.toBeInstanceOf(
          AppError,
        );
      } finally {
        process.env.TBPSR_DEMO_STOCK_RUN = env;
      }
      expect(await counts()).toEqual(before);
      await expect(queue({ definition_version: 2 })).rejects.toThrow();
    });
    it('RPT-STK-AC-002 izin source/read/generate/download terpisah', async () => {
      for (const code of ['report.read', 'report.generate', 'inventory.balance.read']) {
        const before = await counts();
        await permission(code, 'DENY');
        try {
          await expect(queue()).rejects.toMatchObject({ status: 403 });
        } finally {
          await permission(code, 'ALLOW');
        }
        expect(await counts()).toEqual(before);
      }
      await expect(queue({}, randomUUID(), f.noPermission)).rejects.toMatchObject({ status: 403 });
    });
    it('RPT-STK-AC-003 tenant/session/assignment/DENY dan foreign scope ditolak', async () => {
      await expect(
        queue({}, randomUUID(), { ...f.actor, companyId: randomUUID() }),
      ).rejects.toMatchObject({ status: 401 });
      await expect(queue({}, randomUUID(), { ...f.actor, securityEpoch: 2 })).rejects.toMatchObject(
        { status: 401 },
      );
      await deny('WAREHOUSE', warehouse);
      try {
        await expect(queue()).rejects.toMatchObject({ status: 404 });
      } finally {
        await clearDeny();
      }
      await expect(queue({ branch_id: randomUUID() })).rejects.toMatchObject({ status: 404 });
      await sql`UPDATE user_roles SET effective_to=now()-interval '1 second' WHERE company_id=${f.company} AND user_id=${f.actor.userId}`.execute(
        db,
      );
      try {
        await expect(queue()).rejects.toMatchObject({ status: 403 });
      } finally {
        await sql`UPDATE user_roles SET effective_to=NULL WHERE company_id=${f.company} AND user_id=${f.actor.userId}`.execute(
          db,
        );
      }
    });
    it('RPT-STK-AC-004 semua cabang tetap menyaring lokasi DENY', async () => {
      await deny('WAREHOUSE', otherWarehouse);
      try {
        const req = await queue({ warehouse_id: undefined });
        const s = await snap(req.id);
        expect(s.source_locations.map((l) => l.id)).toEqual([location]);
        expect(s.rows).toHaveLength(31);
      } finally {
        await clearDeny();
      }
    });
    it('RPT-STK-AC-005 scope menyempit menolak read/replay snapshot seluruhnya', async () => {
      const key = randomUUID(),
        req = await queue({}, key);
      await deny('WAREHOUSE', warehouse);
      try {
        await expect(service.read(f.actor, req.id)).rejects.toMatchObject({ status: 404 });
        await expect(queue({}, key)).rejects.toThrow();
      } finally {
        await clearDeny();
      }
      await expect(service.read(f.branchOnly, req.id)).rejects.toMatchObject({ status: 404 });
    });
    it('RPT-STK-AC-006 unknown/client context/time/path/cursor ditolak sebelum job', async () => {
      const before = await counts();
      for (const key of [
        'cursor',
        'page_size',
        'company_id',
        'as_of',
        'file_path',
        'CLEAN',
        'output',
      ])
        await expect(queue({ [key]: 'x' })).rejects.toThrow();
      expect(await counts()).toEqual(before);
    });
    it('RPT-STK-AC-007 ordered set >25 DATA sesuai oracle SQL, tanpa hilang/ganda', async () => {
      const req = await queue(),
        s = await snap(req.id);
      const expected = (
        await sql<{
          sku_id: string;
          stock_location_id: string;
        }>`SELECT sku_id,stock_location_id FROM stock_balances WHERE company_id=${f.company} AND stock_location_id=${location} ORDER BY updated_at DESC,sku_id DESC,stock_location_id DESC`.execute(
          db,
        )
      ).rows;
      expect(s.rows.map((r) => [r.sku_id, r.stock_location_id])).toEqual(
        expected.map((r) => [r.sku_id, r.stock_location_id]),
      );
      expect(s.rows).toHaveLength(31);
    });
    it('RPT-STK-AC-008 posting setelah capture tidak mengubah snapshot; key baru berbeda', async () => {
      const req = await queue(),
        before = await snap(req.id);
      frozenId = req.id;
      await movement(0, '1.0000');
      expect(await snap(req.id)).toEqual(before);
      const next = await queue(),
        after = await snap(next.id);
      expect(after.source_hash).not.toBe(before.source_hash);
      expect(
        scaled(after.rows.find((r) => r.sku_id === skus[0]!.id)!.on_hand) -
          scaled(before.rows.find((r) => r.sku_id === skus[0]!.id)!.on_hand),
      ).toBe(10000n);
    });
    it('RPT-STK-AC-009 worker instance baru memakai snapshot persisten dan scan nyata', async () => {
      expect(frozenId).toBeTruthy();
      const before = await snap(frozenId!);
      const restarted = make();
      await restarted.runReport(frozenId!);
      const result = await restarted.read(f.actor, frozenId!);
      expect(result.status).toBe('COMPLETED');
      expect(await snap(frozenId!)).toEqual(before);
      attachment = result.output_attachment_id!;
      expect(attachment).toBeTruthy();
    }, 150000);
    it('RPT-STK-AC-010 exact decimal, beberapa UOM dan projection/ledger oracle', async () => {
      const s = await snap(frozenId!);
      expect(new Set(s.rows.map((r) => r.base_unit_code))).toEqual(new Set(['PCS', 'KG']));
      for (const r of s.rows)
        expect(scaled(r.available)).toBe(scaled(r.on_hand) - scaled(r.reserved));
      const ledger = (
        await sql<{
          quantity: string;
        }>`SELECT sum(qty_delta_base)::text quantity FROM inventory_ledger WHERE company_id=${f.company} AND sku_id=${skus[0]!.id} AND stock_location_id=${location}`.execute(
          db,
        )
      ).rows[0]!;
      expect(scaled(ledger.quantity)).toBe(
        scaled(s.rows.find((r) => r.sku_id === skus[0]!.id)!.on_hand) + 10000n,
      );
    });
    it('RPT-STK-AC-011 saldo nol/anomali/transit mengikuti INV-01', async () => {
      const zero = (
        await sql<{
          qty: string;
        }>`SELECT qty_balance::text qty FROM stock_balances WHERE company_id=${f.company} AND sku_id=${skus[30]!.id} AND stock_location_id=${location}`.execute(
          db,
        )
      ).rows[0]!;
      if (zero.qty !== '0.0000') await movement(30, '10.0000', 'STOCK_ADJUSTMENT');
      const a = await queue({ include_zero: false }),
        b = await queue({ include_zero: true });
      expect((await snap(a.id)).rows).toHaveLength(30);
      expect((await snap(b.id)).rows).toHaveLength(31);
      const trans = await queue({ warehouse_id: undefined, location_id: transit });
      expect((await snap(trans.id)).rows.map((r) => r.location_type)).toEqual(['IN_TRANSIT']);
      await movement(31, '-1.0000', 'OPENING_BALANCE');
      const negative = await queue({ anomaly_only: true });
      expect((await snap(negative.id)).rows.map((r) => r.on_hand)).toEqual(['-1.0000']);
    });
    it('RPT-STK-AC-012 key bersamaan/replay satu receipt; isi berbeda 409', async () => {
      const key = randomUUID(),
        before = await counts();
      const receipts = await Promise.all([queue({}, key), queue({}, key), queue({}, key)]);
      expect(receipts[1]).toEqual(receipts[0]);
      expect(receipts[2]).toEqual(receipts[0]);
      expect(Number((await counts())!.jobs) - Number(before!.jobs)).toBe(1);
      await expect(queue({ q: 'STK' }, key)).rejects.toMatchObject({ status: 409 });
      expect(await queue({}, key)).toEqual(receipts[0]);
    });
    it('RPT-STK-AC-013 fault audit/outbox rollback, sumber dan terminal immutable', async () => {
      const originalAudit = f.audit.append.bind(f.audit),
        originalOutbox = f.outbox.append.bind(f.outbox);
      for (const seam of ['audit', 'outbox']) {
        const before = await counts(),
          bad = make();
        bad.runReport = async () => {};
        if (seam === 'audit') bad.audit.append = () => Promise.reject(Error('fixture audit fault'));
        else bad.outbox.append = () => Promise.reject(Error('fixture outbox fault'));
        try {
          await expect(bad.request(f.actor, randomUUID(), input())).rejects.toThrow();
        } finally {
          bad.audit.append = originalAudit;
          bad.outbox.append = originalOutbox;
        }
        expect(await counts()).toEqual(before);
      }
      await expect(
        sql`UPDATE report_jobs SET source_snapshot_json='{}'::jsonb,version_no=version_no+1 WHERE id=${frozenId!}`.execute(
          db,
        ),
      ).rejects.toThrow();
    });
    it('RPT-STK-AC-014 METADATA selalu ada untuk nol DATA dan waktu frozen', async () => {
      const req = await queue({ q: 'ABSENT' }),
        s = await snap(req.id),
        csv = Buffer.from(s.csv_base64, 'base64').toString();
      expect(s.row_count).toBe(0);
      expect(csv.split('\r\n').filter(Boolean)).toHaveLength(2);
      expect(csv).toContain('"METADATA"');
      expect(csv).toContain(s.data_as_of);
      expect(csv).toContain('"SNAPSHOT"');
    });
    it('RPT-STK-AC-015 bytes privat, formula aman dan unduh dengan izin terbaru', async () => {
      const instruction = await service.downloadInstruction(f.actor, attachment!),
        url = new URL(instruction.download_url, 'http://localhost');
      const result = await service.download(
        f.actor,
        attachment!,
        Number(url.searchParams.get('until')),
        url.searchParams.get('signature')!,
      );
      const s = await snap(frozenId!);
      expect(createHash('sha256').update(result.bytes).digest('hex')).toBe(s.sha256);
      const csv = result.bytes.toString();
      expect(csv).toContain("'=contoh");
      for (const forbidden of [
        'average_cost',
        'minimum_price',
        'storage_key',
        'last_ledger_id',
        'password',
      ])
        expect(csv).not.toContain(forbidden);
      await permission('attachment.read', 'DENY');
      try {
        await expect(service.downloadInstruction(f.actor, attachment!)).rejects.toMatchObject({
          status: 403,
        });
      } finally {
        await permission('attachment.read', 'ALLOW');
      }
    });
    it('RPT-STK-AC-016 receipt/size/parent immutable, bytes tamper dan scan unavailable menolak', async () => {
      const s = await snap(frozenId!),
        key = files.key(f.company, frozenId!),
        path = join(files.root, key),
        original = readFileSync(path),
        instruction = await service.downloadInstruction(f.actor, attachment!),
        url = new URL(instruction.download_url, 'http://localhost');
      writeFileSync(path, Buffer.from('tampered'));
      try {
        await expect(
          service.download(
            f.actor,
            attachment!,
            Number(url.searchParams.get('until')),
            url.searchParams.get('signature')!,
          ),
        ).rejects.toThrow();
      } finally {
        writeFileSync(path, original);
      }
      const req = await queue({ q: 'STK001' }),
        unavailable = new StockFilesRuntime();
      unavailable.scan = () =>
        Promise.reject(new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Scanner fixture unavailable'));
      await make(unavailable).runReport(req.id);
      expect((await service.read(f.actor, req.id)).status).toBe('FAILED');
      await expect(
        sql`UPDATE attachments SET sha256=${'0'.repeat(64)} WHERE id=${attachment!}`.execute(db),
      ).rejects.toThrow();
      expect(s.byte_size).toBe(original.length);
    });
    it('RPT-STK-AC-017 100 DATA diterima,101 ditolak tanpa truncate/receipt', async () => {
      for (let i = 32; i < 100; i++) await movement(i, '1.0000');
      const full = await queue();
      expect((await snap(full.id)).row_count).toBe(100);
      await movement(100, '1.0000');
      const before = await counts();
      await expect(queue()).rejects.toMatchObject({ status: 409 });
      expect(await counts()).toEqual(before);
    }, 60000);
  },
);
