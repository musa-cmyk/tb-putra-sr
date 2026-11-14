import 'reflect-metadata';
import { randomUUID, createHash } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { sql } from 'kysely';
import { z } from 'zod';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { pricingPostgres } from '../helpers/pricing.fixture.js';
import { customerFixture } from '../helpers/customer.fixture.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import {
  ReportRegistry,
  type ReportDefinition,
} from '../../src/modules/files-reporting/report-registry.js';
import { ReportFoundationService } from '../../src/modules/files-reporting/report-foundation.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { FilesReportingModule } from '../../src/modules/files-reporting/files-reporting.module.js';
import { DATABASE, SERVER_CONFIG } from '../../src/infrastructure/tokens.js';
describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL || process.env.PRICING_TEST_DISPOSABLE !== 'true',
)('CTL-08/09/10 fondasi internal PostgreSQL; bukan export utuh', () => {
  let pg: Awaited<ReturnType<typeof pricingPostgres>>,
    f: Awaited<ReturnType<typeof customerFixture>>,
    service: ReportFoundationService,
    definition: ReportDefinition,
    branch: string,
    warehouse: string,
    counter: string;
  const input = () => ({
    report_code: 'DATA_CONTOH',
    format: 'CSV',
    parameters_json: { branch_id: branch, warehouse_id: warehouse, counter_id: counter },
  });
  const make = (registry = new ReportRegistry([definition]), audit = f.audit, outbox = f.outbox) =>
    new ReportFoundationService(
      pg.database,
      new AccessPolicyService(pg.database),
      registry,
      audit,
      new IdempotencyService(),
      outbox,
    );
  const grants = async (fixture: typeof f) => {
    for (const code of ['report.read', 'report.generate', 'attachment.read']) {
      await sql`INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES(${randomUUID()},${code},${code.split('.')[0]},${code.split('.')[1]},'Data contoh: izin fixture disposable',true) ON CONFLICT(code) DO NOTHING`.execute(
        pg.database,
      );
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${fixture.company},${fixture.role},id,'ALLOW',${fixture.actor.userId} FROM permissions WHERE code=${code}`.execute(
        pg.database,
      );
    }
  };
  beforeAll(async () => {
    pg = await pricingPostgres();
    f = await customerFixture(pg.database);
    await grants(f);
    branch = randomUUID();
    warehouse = randomUUID();
    counter = randomUUID();
    await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES(${branch},${f.company},'FILE_DEMO','Cabang Data contoh','{}',${f.actor.userId})`.execute(
      pg.database,
    );
    await sql`INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES(${warehouse},${f.company},${branch},'FILE_DEMO','Gudang Data contoh','{}',${f.actor.userId})`.execute(
      pg.database,
    );
    await sql`INSERT INTO counters(id,company_id,branch_id,code,name,default_warehouse_id,created_by) VALUES(${counter},${f.company},${branch},'FILE_DEMO','Counter Data contoh',${warehouse},${f.actor.userId})`.execute(
      pg.database,
    );
    definition = {
      code: 'DATA_CONTOH',
      name: 'Laporan fixture Data contoh',
      formats: ['CSV', 'PDF'],
      sourcePermission: 'master.customer.read',
      configured: () => true,
      parse: (raw) =>
        z
          .object({
            branch_id: z.string().uuid(),
            warehouse_id: z.string().uuid(),
            counter_id: z.string().uuid(),
          })
          .strict()
          .parse(raw),
      parent: async (params, trx) =>
        (
          await sql<{
            companyId: string;
            branchId: string;
            warehouseId: string;
            counterId: string;
          }>`SELECT b.company_id "companyId",b.id "branchId",w.id "warehouseId",c.id "counterId" FROM branches b JOIN warehouses w ON w.company_id=b.company_id AND w.branch_id=b.id JOIN counters c ON c.company_id=b.company_id AND c.branch_id=b.id WHERE b.id=${params.branch_id}::uuid AND w.id=${params.warehouse_id}::uuid AND c.id=${params.counter_id}::uuid`.execute(
            trx,
          )
        ).rows[0] ?? null,
    };
    service = make();
  }, 60000);
  afterAll(async () => pg?.close());
  const counts = async () => {
    const rows = [];
    for (const table of [
      'attachments',
      'report_jobs',
      'audit_logs',
      'outbox_events',
      'idempotency_keys',
      'inventory_ledger',
      'inventory_postings',
      'stock_reservations',
      'sales_orders',
    ])
      rows.push({
        table,
        n: (
          await sql<{ n: string }>`SELECT count(*)::text n FROM ${sql.table(table)}`.execute(
            pg.database,
          )
        ).rows[0]!.n,
      });
    return rows;
  };
  it('registry produksi kosong; config tak sah menolak tanpa metadata/outbox/idempotency', async () => {
    const before = await counts();
    const closed = make(new ReportRegistry());
    expect(await closed.catalog(f.actor)).toEqual({ items: [] });
    await expect(closed.request(f.actor, randomUUID(), input())).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    const unavailable = make(new ReportRegistry([{ ...definition, configured: () => false }]));
    expect((await unavailable.catalog(f.actor)).items[0]!.available).toBe(false);
    await expect(unavailable.request(f.actor, randomUUID(), input())).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
    expect(await counts()).toEqual(before);
  });
  it('bootstrap modul tetap tanpa registry aktif, controller atau worker', async () => {
    class Infra {}
    Global()(Infra);
    Module({
      providers: [
        { provide: DATABASE, useValue: pg.database },
        { provide: SERVER_CONFIG, useValue: f.config },
      ],
      exports: [DATABASE, SERVER_CONFIG],
    })(Infra);
    class Application {}
    Module({ imports: [Infra, FilesReportingModule] })(Application);
    const before = await counts(),
      app = await NestFactory.createApplicationContext(Application, {
        logger: false,
        abortOnError: false,
      });
    try {
      const runtime = app.get(ReportFoundationService);
      expect(await runtime.catalog(f.actor)).toEqual({ items: [] });
      await expect(runtime.request(f.actor, randomUUID(), input())).rejects.toMatchObject({
        code: 'RESOURCE_NOT_FOUND',
      });
      expect(await counts()).toEqual(before);
    } finally {
      await app.close();
    }
  });
  it('snapshot QUEUED/as-of dan read terotorisasi tanpa file/key/error raw', async () => {
    const result = await service.request(f.actor, randomUUID(), input());
    expect(result).toMatchObject({
      status: 'QUEUED',
      format: 'CSV',
      output_attachment_id: null,
      output_available: false,
    });
    expect(Number.isFinite(Date.parse(result.as_of_at))).toBe(true);
    const before = await counts();
    expect(await service.read(f.actor, result.id)).toMatchObject(result);
    expect((await service.read(f.actor, result.id)).parameters_json).toEqual(
      input().parameters_json,
    );
    expect(JSON.stringify(result)).not.toMatch(/storage_key|error_message|password|token/);
    expect(await counts()).toEqual(before);
  });
  it('retry sama menjaga ID/as-of; perubahan body konflik tanpa duplikasi', async () => {
    const key = randomUUID(),
      first = await service.request(f.actor, key, input()),
      before = await counts();
    expect(await service.request(f.actor, key, input())).toEqual(first);
    await expect(
      service.request(f.actor, key, { ...input(), format: 'PDF' }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(await counts()).toEqual(before);
  });
  it('dua request bersamaan menjadi satu metadata, audit, outbox dan idempotency', async () => {
    const key = randomUUID();
    const [a, b] = await Promise.all([
      service.request(f.actor, key, input()),
      service.request(f.actor, key, input()),
    ]);
    expect(a).toEqual(b);
    for (const [table, column] of [
      ['report_jobs', 'id'],
      ['audit_logs', 'entity_id'],
      ['outbox_events', 'aggregate_id'],
    ] as const)
      expect(
        (
          await sql<{
            n: string;
          }>`SELECT count(*)::text n FROM ${sql.table(table)} WHERE ${sql.ref(column)}=${a.id}`.execute(
            pg.database,
          )
        ).rows[0]!.n,
      ).toBe('1');
  });
  it('role kurang izin dan session dicabut menolak sebelum efek', async () => {
    const before = await counts();
    await expect(service.catalog(f.noPermission)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(service.request(f.noPermission, randomUUID(), input())).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      service.read({ ...f.actor, sessionId: randomUUID() }, randomUUID()),
    ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
    expect(await counts()).toEqual(before);
  });
  it('report.generate/read dan attachment.read tidak saling menggantikan', async () => {
    const job = await service.request(f.actor, randomUUID(), input());
    for (const code of [
      'report.read',
      'report.generate',
      'attachment.read',
      'master.customer.read',
    ]) {
      await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND role_id=${f.role} AND permission_id IN(SELECT id FROM permissions WHERE code=${code})`.execute(
        pg.database,
      );
      try {
        const before = await counts();
        if (code === 'attachment.read')
          await expect(service.output(f.actor, job.id)).rejects.toMatchObject({
            code: 'FORBIDDEN',
          });
        else
          await expect(service.request(f.actor, randomUUID(), input())).rejects.toMatchObject({
            code: 'FORBIDDEN',
          });
        expect(await counts()).toEqual(before);
      } finally {
        await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code=${code}`.execute(
          pg.database,
        );
      }
    }
    await expect(service.output(f.actor, job.id)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it('DENY empat scope berlaku pada read dan replay sebelum data/cache', async () => {
    const key = randomUUID(),
      job = await service.request(f.actor, key, input());
    for (const [type, id] of [
      ['COMPANY', f.company],
      ['BRANCH', branch],
      ['WAREHOUSE', warehouse],
      ['COUNTER', counter],
    ] as const) {
      await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.actor.userId},${type},${id},'DENY',${f.actor.userId})`.execute(
        pg.database,
      );
      try {
        const before = await counts();
        await expect(service.read(f.actor, job.id)).rejects.toMatchObject({
          code: 'RESOURCE_NOT_FOUND',
        });
        await expect(service.request(f.actor, key, input())).rejects.toMatchObject({
          code: 'RESOURCE_NOT_FOUND',
        });
        expect(await counts()).toEqual(before);
      } finally {
        await sql`DELETE FROM user_scopes WHERE company_id=${f.company} AND user_id=${f.actor.userId} AND scope_type=${type} AND scope_id=${id} AND effect='DENY'`.execute(
          pg.database,
        );
      }
    }
  });
  it('parent palsu, tenant lain dan parameter sensitif tidak menulis', async () => {
    const other = await customerFixture(pg.database);
    await grants(other);
    const job = await service.request(f.actor, randomUUID(), input());
    const before = await counts();
    await expect(service.read(other.actor, job.id)).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    await expect(
      service.request(f.actor, randomUUID(), {
        ...input(),
        parameters_json: { ...input().parameters_json, branch_id: randomUUID() },
      }),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    for (const field of ['password', 'identity_number', 'tax_number', 'storage_key'])
      await expect(
        service.request(f.actor, randomUUID(), {
          ...input(),
          parameters_json: { ...input().parameters_json, [field]: 'Data contoh' },
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await counts()).toEqual(before);
  });
  it('kegagalan audit/outbox rollback seluruh metadata dan klaim', async () => {
    for (const failing of [
      make(undefined, { append: () => Promise.reject(new Error('Data contoh failure')) }),
      make(undefined, undefined, {
        append: () => Promise.reject(new Error('Data contoh failure')),
      }),
    ]) {
      const before = await counts();
      await expect(failing.request(f.actor, randomUUID(), input())).rejects.toThrow(
        'Data contoh failure',
      );
      expect(await counts()).toEqual(before);
    }
  });
  it('DB menjaga snapshot/state/terminal tanpa mengaku export berhasil', async () => {
    const key = randomUUID(),
      job = await service.request(f.actor, key, input());
    await expect(
      sql`UPDATE report_jobs SET parameters_json='{}' WHERE id=${job.id}`.execute(pg.database),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`UPDATE report_jobs SET status='COMPLETED',version_no=version_no+1 WHERE id=${job.id}`.execute(
        pg.database,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`DELETE FROM report_jobs WHERE id=${job.id}`.execute(pg.database),
    ).rejects.toMatchObject({ code: '23514' });
    await sql`UPDATE report_jobs SET status='FAILED',completed_at=clock_timestamp(),error_message='Data contoh: private path suppressed',version_no=version_no+1 WHERE id=${job.id}`.execute(
      pg.database,
    );
    expect(JSON.stringify(await service.read(f.actor, job.id))).not.toContain('private path');
    expect(await service.request(f.actor, key, input())).toEqual(job);
    expect((await service.read(f.actor, job.id)).status).toBe('FAILED');
    await expect(
      sql`UPDATE report_jobs SET status='RUNNING',version_no=version_no+1 WHERE id=${job.id}`.execute(
        pg.database,
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it('metadata attachment hash/size dan bukti immutable; tidak membuat file/URL', async () => {
    const id = randomUUID(),
      hash = createHash('sha256').update('Data contoh').digest('hex');
    await sql`INSERT INTO attachments(id,company_id,storage_key,file_name,mime_type,byte_size,sha256,classification,uploaded_by,uploaded_at,created_by) VALUES(${id},${f.company},${'private/DATA_CONTOH/' + id},'data-contoh.txt','text/plain',11,${hash},'DATA_CONTOH',${f.actor.userId},clock_timestamp(),${f.actor.userId})`.execute(
      pg.database,
    );
    await expect(
      sql`UPDATE attachments SET sha256=${'0'.repeat(64)} WHERE id=${id}`.execute(pg.database),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`DELETE FROM attachments WHERE id=${id}`.execute(pg.database),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`INSERT INTO attachments(id,company_id,storage_key,file_name,mime_type,byte_size,sha256,classification,uploaded_by,uploaded_at) VALUES(${randomUUID()},${f.company},${randomUUID()},'data.txt','text/plain',-1,${hash},'DATA_CONTOH',${f.actor.userId},now())`.execute(
        pg.database,
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it('FK metadata tetap satu tenant dan hash invalid ditolak', async () => {
    const other = await customerFixture(pg.database),
      hash = createHash('sha256').update('Data contoh').digest('hex');
    const before = await counts();
    await expect(
      sql`INSERT INTO attachments(id,company_id,storage_key,file_name,mime_type,byte_size,sha256,classification,uploaded_by,uploaded_at) VALUES(${randomUUID()},${f.company},${randomUUID()},'data.txt','text/plain',11,${hash},'DATA_CONTOH',${other.actor.userId},now())`.execute(
        pg.database,
      ),
    ).rejects.toMatchObject({ code: '23503' });
    await expect(
      sql`INSERT INTO attachments(id,company_id,storage_key,file_name,mime_type,byte_size,sha256,classification,uploaded_by,uploaded_at) VALUES(${randomUUID()},${f.company},${randomUUID()},'data.txt','text/plain',11,${'x'.repeat(64)},'DATA_CONTOH',${f.actor.userId},now())`.execute(
        pg.database,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    expect(await counts()).toEqual(before);
  });
});
