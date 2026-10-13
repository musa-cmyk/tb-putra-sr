import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import { createPool, createDatabase, runDatabaseRelease, verifyMigrations } from '@tbpsr/database';
import { customerFixture } from '../helpers/customer.fixture.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { ProductSkuService } from '../../src/modules/reference-master/product-sku.service.js';
import { ReferenceMasterService } from '../../src/modules/reference-master/reference-master.service.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { ApprovalRequestService } from '../../src/modules/approvals/approval-request.service.js';
import { ApprovalActionService } from '../../src/modules/approvals/approval-action.service.js';
import { MigrationApprovalAdapter } from '../../src/modules/migration-demo/migration-approval.adapter.js';
import { MigrationDemoService } from '../../src/modules/migration-demo/migration.service.js';
import { DemoFilesRuntime } from '../../src/modules/migration-demo/demo-files.runtime.js';
import { assertDemoScanCapacity } from '../../src/modules/migration-demo/demo-resource-guard.js';
import { digest } from '../../src/modules/migration-demo/migration.schemas.js';

describe.skipIf(process.env.TBPSR_DEMO_NATIVE !== 'true')(
  'MIG-AC: PostgreSQL dan scan nyata DEMO, belum bukti browser',
  () => {
    let db: ReturnType<typeof createDatabase>;
    let f: Awaited<ReturnType<typeof customerFixture>>;
    let service: MigrationDemoService, master: ProductSkuService;
    let category: string, unit: string;
    let reconciledBatch: { id: string; version_no: number } | undefined;
    beforeAll(async () => {
      const url = new URL(process.env.DATABASE_URL ?? 'https://invalid');
      if (url.hostname !== '127.0.0.1' || !/^\/tbpsr_demo_import_[a-z0-9_]+$/.test(url.pathname))
        throw new Error('Target DEMO terisolasi diperlukan');
      const pool = createPool(url.toString());
      db = createDatabase(pool);
      const identity = await pool.query<{ name: string; version: string }>(
        "SELECT current_database() AS name,current_setting('server_version') AS version",
      );
      expect(identity.rows[0].name).toBe(url.pathname.slice(1));
      expect(identity.rows[0].version).toMatch(/^17\.9/);
      await runDatabaseRelease(pool);
      await verifyMigrations(pool);
      f = await customerFixture(db);
      const access = new AccessPolicyService(db),
        idem = new IdempotencyService();
      const registry = new ApprovalSubjectAdapterRegistry();
      const requests = new ApprovalRequestService(db, registry, access, idem, f.audit, f.outbox);
      const actions = new ApprovalActionService(db, registry, access, idem, f.audit, f.outbox);
      master = new ProductSkuService(db, f.audit, idem, f.outbox);
      service = new MigrationDemoService(
        db,
        access,
        f.audit,
        f.outbox,
        idem,
        requests,
        actions,
        master,
        new DemoFilesRuntime(),
      );
      new MigrationApprovalAdapter(registry, service).onModuleInit();
      const codes = [
        'migration.manage',
        'migration.read',
        'migration.validate',
        'migration.approve',
        'migration.commit',
        'reconciliation.run',
        'attachment.create',
        'attachment.read',
        'report.read',
        'report.generate',
        'approval.request.create',
        'approval.request.read',
        'approval.action.create',
        'master.product.create',
        'master.sku.create',
      ];
      for (const code of codes) {
        await sql`INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES(${randomUUID()},${code},${code.split('.')[0]},${code.split('.').at(-1)},'DEMO sintetis',true) ON CONFLICT(code) DO NOTHING`.execute(
          db,
        );
        await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code=${code} ON CONFLICT DO NOTHING`.execute(
          db,
        );
      }
      const checkerRole = randomUUID();
      await sql`INSERT INTO roles(id,company_id,code,name,system_role,created_by) VALUES(${checkerRole},${f.company},'DEMO_CHECKER','Pemeriksa sintetis',false,${f.actor.userId})`.execute(
        db,
      );
      await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${f.company},${f.noPermission.userId},${checkerRole},now()-interval '1 day',${f.actor.userId})`.execute(
        db,
      );
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${checkerRole},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code IN('migration.read','migration.approve','approval.request.read','approval.action.create')`.execute(
        db,
      );
      const policy = randomUUID();
      await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by) VALUES(${policy},${f.company},'migration','migration.batch.approve','COMPANY',${f.company},'{"source_system":"DEMO","import_type":"PRODUCT_SKU"}',now()-interval '1 day',${f.actor.userId})`.execute(
        db,
      );
      await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by) VALUES(${randomUUID()},${f.company},${policy},1,${checkerRole},1,false,${f.actor.userId})`.execute(
        db,
      );
      const refs = new ReferenceMasterService(db, f.audit, idem, f.outbox);
      category = (
        await refs.create('category', f.actor, randomUUID(), {
          code: 'DEMO',
          name: 'Kategori sintetis',
        })
      ).id;
      unit = (
        await refs.create('unit', f.actor, randomUUID(), {
          code: 'PCS',
          name: 'Buah sintetis',
          dimension: 'COUNT',
          decimal_scale: 0,
        })
      ).id;
    }, 120_000);
    afterAll(async () => {
      await db?.destroy();
    });

    it('menolak tanpa izin, scan file privat, review independen, rollback atomic, retry, rekonsiliasi dan CSV privat', async () => {
      const input = { source_system: 'DEMO', source_version: '1', import_type: 'PRODUCT_SKU' };
      await expect(service.create(f.noPermission, randomUUID(), input)).rejects.toMatchObject({
        status: 403,
      });
      const batch = await service.create(f.actor, randomUUID(), input);
      await expect(
        service.commit(f.actor, randomUUID(), batch.id, batch.version_no),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      await expect(
        service.read({ ...f.actor, companyId: randomUUID() }, batch.id),
      ).rejects.toMatchObject({ status: 401 });
      const bytes = Buffer.from(
        JSON.stringify({
          schema_version: 1,
          source_system: 'DEMO',
          source_version: '1',
          products: [
            {
              source_record_id: 'DEMO-P1',
              code: ' contoh ',
              name: 'Produk sintetis',
              category_id: category,
            },
          ],
          skus: [
            {
              source_record_id: 'DEMO-S1',
              product_source_record_id: 'DEMO-P1',
              sku: 'CONTOH-S1',
              base_unit_id: unit,
            },
          ],
        }),
      );
      const intent = await service.presign(f.actor, randomUUID(), {
        parent_id: batch.id,
        expected_version: batch.version_no,
        file_name: 'demo.json',
        sha256: digest(bytes),
        byte_size: bytes.length,
      });
      const upload = new URL(intent.upload_url, 'http://localhost');
      const until = Number(upload.searchParams.get('until')),
        signature = upload.searchParams.get('signature')!;
      await expect(
        service.upload(f.actor, intent.id, Buffer.from('{}'), until, signature),
      ).rejects.toMatchObject({ status: 422 });
      await service.upload(f.actor, intent.id, bytes, until, signature);
      await service.complete(f.actor, randomUUID(), intent.id);
      let current = await service.preview(f.actor, batch.id);
      await expect(
        service.map(f.actor, randomUUID(), batch.id, current.version_no - 1),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
      const mapped = await service.map(f.actor, randomUUID(), batch.id, current.version_no);
      await service.validate(f.actor, randomUUID(), batch.id, mapped.version_no);
      await service.runValidation(f.actor, batch.id);
      current = await service.preview(f.actor, batch.id);
      expect(current.status, JSON.stringify(current.summary)).toBe('NEEDS_REVIEW');
      expect(current.rows).toHaveLength(2);
      const approval = (
        await sql<{
          version_no: number;
        }>`SELECT version_no FROM approval_requests WHERE id=${current.approval_request_id}`.execute(
          db,
        )
      ).rows[0]!;
      await expect(
        service.approve(f.actor, randomUUID(), batch.id, current.version_no, approval.version_no),
      ).rejects.toMatchObject({ status: 403 });
      const approveKey = randomUUID();
      const approved = await service.approve(
        f.noPermission,
        approveKey,
        batch.id,
        current.version_no,
        approval.version_no,
      );
      expect(
        await service.approve(
          f.noPermission,
          approveKey,
          batch.id,
          current.version_no,
          approval.version_no,
        ),
      ).toEqual(approved);
      current = await service.preview(f.actor, batch.id);
      expect(current.status).toBe('APPROVED');
      // Referensi yang berubah sesudah approval wajib ditinjau ulang; approval lama tetap utuh.
      await sql`UPDATE categories SET version_no=version_no+1,updated_at=now(),updated_by=${f.actor.userId} WHERE id=${category}`.execute(
        db,
      );
      await expect(
        service.commit(f.actor, randomUUID(), batch.id, current.version_no),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      const remapped = await service.map(f.actor, randomUUID(), batch.id, current.version_no);
      await service.validate(f.actor, randomUUID(), batch.id, remapped.version_no);
      await service.runValidation(f.actor, batch.id);
      current = await service.preview(f.actor, batch.id);
      expect(current.status).toBe('NEEDS_REVIEW');
      const nextApproval = (
        await sql<{
          version_no: number;
        }>`SELECT version_no FROM approval_requests WHERE id=${current.approval_request_id}`.execute(
          db,
        )
      ).rows[0]!;
      await service.approve(
        f.noPermission,
        randomUUID(),
        batch.id,
        current.version_no,
        nextApproval.version_no,
      );
      current = await service.preview(f.actor, batch.id);
      const before = async () =>
        (
          await sql`SELECT (SELECT count(*) FROM products WHERE company_id=${f.company}) products,(SELECT count(*) FROM product_skus WHERE company_id=${f.company}) skus,(SELECT count(*) FROM sku_units WHERE company_id=${f.company}) units,(SELECT count(*) FROM external_identifiers WHERE company_id=${f.company}) ids,(SELECT count(*) FROM audit_logs WHERE company_id=${f.company}) audit,(SELECT count(*) FROM outbox_events WHERE company_id=${f.company}) outbox,(SELECT count(*) FROM idempotency_keys WHERE company_id=${f.company}) idempotency`.execute(
            db,
          )
        ).rows;
      const original = await before();
      const fault = vi
        .spyOn(master, 'createSku')
        .mockRejectedValueOnce(new Error('Fault sintetis sesudah product'));
      const key = randomUUID();
      await expect(service.commit(f.actor, key, batch.id, current.version_no)).rejects.toThrow(
        'Fault sintetis',
      );
      fault.mockRestore();
      expect(await before()).toEqual(original);
      expect((await service.preview(f.actor, batch.id)).status).toBe('APPROVED');
      const [committed, concurrent] = await Promise.all([
        service.commit(f.actor, key, batch.id, current.version_no),
        service.commit(f.actor, key, batch.id, current.version_no),
      ]);
      expect(concurrent).toEqual(committed);
      expect(committed.status).toBe('COMMITTED');
      expect(await service.commit(f.actor, key, batch.id, current.version_no)).toEqual(committed);
      const reconciled = await service.reconcile(
        f.actor,
        randomUUID(),
        batch.id,
        committed.version_no,
      );
      expect(reconciled.summary.reconciliation).toMatchObject({
        result: 'MATCH',
        source_count: 2,
        matched_count: 2,
      });
      const firstPage = await service.pageRows(f.actor, batch.id, 1);
      expect(firstPage.rows).toHaveLength(1);
      const lastPage = await service.pageRows(f.actor, batch.id, 1, firstPage.next_cursor!);
      expect(lastPage.rows).toHaveLength(1);
      expect(lastPage.next_cursor).toBeNull();
      expect(firstPage.rows[0]!.row_ref).not.toBe(lastPage.rows[0]!.row_ref);
      await expect(
        sql`UPDATE migration_rows SET raw_json='{}',version_no=version_no+1 WHERE batch_id=${batch.id}`.execute(
          db,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        sql`UPDATE migration_files SET sha256=${'0'.repeat(64)},version_no=version_no+1 WHERE id=${intent.id}`.execute(
          db,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      reconciledBatch = { id: batch.id, version_no: reconciled.version_no };
    }, 180_000);

    it('menghasilkan laporan CSV privat setelah kapasitas scan berikutnya terverifikasi', async () => {
      expect(reconciledBatch, 'Tahap commit dan rekonsiliasi harus lulus dahulu').toBeDefined();
      // Hanya menunggu pembacaan kapasitas; tidak memulai scan saat RAM kurang.
      let capacityReady = false;
      for (let attempt = 0; attempt < 10; attempt++) {
        try {
          await assertDemoScanCapacity();
          capacityReady = true;
          break;
        } catch {
          if (attempt === 0)
            console.info('Scan CSV ditunda sampai kapasitas host kembali memenuhi batas.');
        }
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
      expect(capacityReady, 'Scan CSV tertahan batas kapasitas; tidak dijalankan').toBe(true);
      const job = await service.report(f.actor, randomUUID(), {
        parameters_json: {
          batch_id: reconciledBatch!.id,
          expected_version: reconciledBatch!.version_no,
          definition_version: 1,
        },
      });
      await service.runReport(job.id);
      const report = await service.readReport(f.actor, job.id);
      const failure = (
        await sql`SELECT error_message FROM report_jobs WHERE id=${job.id}`.execute(db)
      ).rows;
      expect(report.status, JSON.stringify(failure)).toBe('COMPLETED');
      const instruction = await service.downloadInstruction(f.actor, report.output_attachment_id!);
      const url = new URL(instruction.download_url, 'http://localhost');
      const file = await service.download(
        f.actor,
        report.output_attachment_id!,
        Number(url.searchParams.get('until')),
        url.searchParams.get('signature')!,
      );
      expect(file.mime).toBe('text/csv');
      expect(file.bytes.toString()).toContain('DEMO-S1');
      await expect(
        service.downloadInstruction(f.noPermission, report.output_attachment_id!),
      ).rejects.toMatchObject({ status: 403 });
    }, 180_000);
  },
);
