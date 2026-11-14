import 'reflect-metadata';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createPool, createDatabase, verifyMigrations, type Database } from '@tbpsr/database';
import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesOnlyFixture } from '../helpers/sales-only.fixture.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { PricingService } from '../../src/modules/pricing/pricing.service.js';
import { PricingResolverService } from '../../src/modules/pricing/pricing-resolver.service.js';
import { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import { SalesDraftRuntime } from '../../src/modules/sales/sales-draft-runtime.js';
import { SalesDraftWriteService } from '../../src/modules/sales/sales-draft-write.service.js';
import { SalesReadService } from '../../src/modules/sales/sales-read.service.js';

const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
async function fingerprints(db: Database) {
  const tables = (
    await sql<{
      tablename: string;
    }>`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`.execute(db)
  ).rows;
  const result = [];
  for (const { tablename } of tables) {
    const rows = (
      await sql`SELECT to_jsonb(t) row_snapshot FROM ${sql.table(tablename)} t ORDER BY to_jsonb(t)::text`.execute(
        db,
      )
    ).rows;
    result.push({ table: tablename, count: rows.length, sha256: hash(JSON.stringify(rows)) });
  }
  return result;
}

describe.skipIf(!process.env.LOCAL024_RUN)(
  'NFR-06/SYS-008/011: pemulihan DRAFT sesudah restart PostgreSQL',
  () => {
    it('target baru pulih, proses PG benar-benar berganti, replay dan write berikutnya aman; sumber utuh', async () => {
      const pg = await local024Postgres();
      let sourceClosed = false;
      let sourceAfter: Database | undefined;
      let restored: Database | undefined;
      const run = process.env.LOCAL024_RUN!,
        source = 'pricing_test_local024_' + run;
      const container = process.env.LOCAL024_CONTAINER!,
        docker = process.env.LOCAL024_DOCKER!,
        output = process.env.LOCAL024_OUTPUT!;
      const checks: string[] = [];
      const proof: Record<string, unknown> = {
        result: 'FAIL',
        source,
        checks,
        scope: 'LOCAL041_SYNTHETIC_PG_RESTART',
        progressPercent: 52.25,
      };
      const raw = (args: string[], input?: Buffer | string) =>
        spawnSync(docker, ['--context', 'desktop-linux', ...args], {
          windowsHide: true,
          encoding: undefined,
          input,
          timeout: 30000,
          maxBuffer: 32 * 1024 * 1024,
        });
      const d = (args: string[], input?: Buffer | string) => {
        const result = raw(args, input);
        if (result.status !== 0)
          throw Error('Operasi rehearsal ' + args[0] + ' gagal; rincian rahasia tidak dicetak.');
        return result.stdout;
      };
      const exec = (args: string[], input?: Buffer | string) =>
        d(['exec', ...(input !== undefined ? ['-i'] : []), container, ...args], input);
      const inspectOwned = () => {
        const info = JSON.parse(d(['inspect', container]).toString()) as {
          Id: string;
          Image: string;
          Config: { Labels: Record<string, string> };
          Mounts: { Type: string; Name: string }[];
          NetworkSettings: { Ports: Record<string, { HostIp: string; HostPort: string }[]> };
        }[];
        const row = info[0]!;
        if (
          !/^\d{17}_[a-f0-9]{6}$/.test(run) ||
          container !== 'tbpsr-local024-' + run ||
          row.Config.Labels['tbpsr.purpose'] !== 'local024-draft-disposable' ||
          row.Config.Labels['tbpsr.review-run'] !== run ||
          row.Mounts.length !== 1 ||
          row.Mounts[0]!.Type !== 'volume' ||
          row.Mounts[0]!.Name !== container + '-data' ||
          row.NetworkSettings.Ports['5432/tcp']?.length !== 1 ||
          row.NetworkSettings.Ports['5432/tcp'][0]!.HostIp !== '127.0.0.1'
        )
          throw Error('Ownership container tidak cocok; restart diblokir.');
        return {
          id: row.Id,
          image: row.Image,
          volume: row.Mounts[0]!.Name,
          port: row.NetworkSettings.Ports['5432/tcp'][0]!.HostPort,
        };
      };
      try {
        const ownedBefore = inspectOwned();
        const f = await salesOnlyFixture(pg.database);
        const createKey = randomUUID(),
          updateKey = randomUUID(),
          input = f.draftInput();
        const created = await f.writer.create(f.cashier, createKey, input, f.context);
        const patch = {
          items: [
            {
              id: created.items[0]!.id,
              sku_id: f.draftSku.id,
              unit_id: f.draftUnit.id,
              qty: '2.5000',
            },
          ],
        };
        const updated = await f.writer.update(
          f.cashier,
          updateKey,
          created.id,
          1,
          patch,
          f.context,
        );
        const before = await fingerprints(pg.database);
        const sourceStart = (
          await sql<{ at: Date }>`SELECT pg_postmaster_start_time() at`.execute(pg.database)
        ).rows[0]!.at.toISOString();
        const archive = exec([
          'pg_dump',
          '-U',
          'demo_test',
          '-d',
          source,
          '--format=custom',
          '--no-owner',
          '--no-acl',
        ]);
        const backupPath = join(output, 'restart-recovery.dump');
        await writeFile(backupPath, archive);
        proof.backupSha256 = hash(archive);
        // Baca kembali bukti lokal sebelum menggunakannya; file ini hanya berisi data sintetis.
        const dump = await readFile(backupPath);
        expect(hash(dump)).toBe(proof.backupSha256);
        const restoreRun =
          new Date().toISOString().replace(/\D/g, '') + '_' + randomBytes(3).toString('hex');
        const target = 'pricing_test_local024_' + restoreRun;
        proof.target = target;
        if (target === source) throw Error('Target pemulihan tidak boleh sama dengan sumber.');
        const exists = exec(
          ['psql', '-U', 'demo_test', '-d', source, '-tA', '-v', 'ON_ERROR_STOP=1'],
          `SELECT count(*) FROM pg_database WHERE datname='${target}';`,
        )
          .toString()
          .trim();
        expect(exists).toBe('0');
        exec(['createdb', '-U', 'demo_test', target]);
        const archiveList = exec(['pg_restore', '--list'], dump).toString('utf8');
        const filtered = archiveList
          .split('\n')
          .filter((line) => !/^\d+;.*\b(DATABASE|DATABASE PROPERTIES)\b/.test(line))
          .join('\n');
        exec(['sh', '-c', 'cat > /tmp/local041-restore-list.txt'], filtered);
        exec(
          [
            'pg_restore',
            '-U',
            'demo_test',
            '--dbname=' + target,
            '--no-owner',
            '--no-acl',
            '--exit-on-error',
            '--use-list=/tmp/local041-restore-list.txt',
          ],
          dump,
        );
        exec(
          ['psql', '-U', 'demo_test', '-d', target, '-v', 'ON_ERROR_STOP=1'],
          `COMMENT ON DATABASE "${target}" IS '${JSON.stringify({ purpose: 'local024-draft-disposable', run: restoreRun })}';`,
        );
        checks.push('RESTORE_NEW_TARGET_SOURCE_NOT_REPLACED');
        const targetAddress = new URL(process.env.PRICING_TEST_DATABASE_URL!);
        targetAddress.pathname = '/' + target;
        const pool = createPool(targetAddress.toString());
        restored = createDatabase(pool);
        await SalesDraftRuntime.verifiedDemo(restored, targetAddress.toString(), restoreRun);
        await verifyMigrations(pool);
        expect(await fingerprints(restored)).toEqual(before);
        proof.tables = before.length;
        proof.migrations = (
          await sql<{ n: string }>`SELECT count(*)::text n FROM schema_migrations`.execute(restored)
        ).rows[0]!.n;
        checks.push('ALL_TABLES_AND_MIGRATIONS_MATCH_BEFORE_RESTART');
        await restored.destroy();
        restored = undefined;
        await pg.close();
        sourceClosed = true;
        // Hanya container fresh yang label/run/volume-nya telah dibuktikan boleh direstart.
        expect(inspectOwned()).toEqual(ownedBefore);
        const restartAt = Date.now();
        d(['restart', '--time', '10', container]);
        let ready = false;
        for (let attempt = 0; attempt < 30; attempt++) {
          if (
            raw([
              'exec',
              container,
              'pg_isready',
              '-h',
              '127.0.0.1',
              '-U',
              'demo_test',
              '-d',
              target,
            ]).status === 0
          ) {
            ready = true;
            break;
          }
          await new Promise((done) => setTimeout(done, 500));
        }
        expect(ready).toBe(true);
        const ownedAfter = inspectOwned();
        expect({ id: ownedAfter.id, image: ownedAfter.image, volume: ownedAfter.volume }).toEqual({
          id: ownedBefore.id,
          image: ownedBefore.image,
          volume: ownedBefore.volume,
        });
        // Docker dapat mengganti random host port saat restart. Ambil hanya dari
        // container owned yang sama dan tetap wajib terikat 127.0.0.1.
        targetAddress.port = ownedAfter.port;
        proof.loopbackPortBefore = ownedBefore.port;
        proof.loopbackPortAfter = ownedAfter.port;
        const freshPool = createPool(targetAddress.toString());
        restored = createDatabase(freshPool);
        const runtime = await SalesDraftRuntime.verifiedDemo(
          restored,
          targetAddress.toString(),
          restoreRun,
        );
        await verifyMigrations(freshPool);
        const targetStart = (
          await sql<{ at: Date }>`SELECT pg_postmaster_start_time() at`.execute(restored)
        ).rows[0]!.at.toISOString();
        expect(targetStart).not.toBe(sourceStart);
        proof.postgresStartBefore = sourceStart;
        proof.postgresStartAfter = targetStart;
        proof.restartReadyObservedMs = Date.now() - restartAt;
        expect(await fingerprints(restored)).toEqual(before);
        checks.push('POSTGRES_PROCESS_RESTART_NEW_POOL_ALL_TABLES_MATCH');
        const access = new AccessPolicyService(restored),
          audit = new AuditService(),
          idempotency = new IdempotencyService(),
          outbox = new OutboxService();
        const pricing = new PricingService(restored, access, audit, idempotency, outbox);
        const writer = new SalesDraftWriteService(
          restored,
          access,
          audit,
          idempotency,
          outbox,
          new PricingResolverService(pricing),
          new DocumentNumberService(audit),
          runtime,
        );
        const reader = new SalesReadService(restored, access, runtime);
        expect(await reader.detail(f.cashier, created.id)).toMatchObject({
          id: created.id,
          document_no: created.document_no,
          version_no: 2,
          grand_total: updated.grand_total,
          rounding_adjustment: updated.rounding_adjustment,
        });
        expect(await writer.create(f.cashier, createKey, input, f.context)).toEqual(created);
        expect(await writer.update(f.cashier, updateKey, created.id, 1, patch, f.context)).toEqual(
          updated,
        );
        expect(await fingerprints(restored)).toEqual(before);
        checks.push('FRESH_SERVICES_READ_AND_EXACT_CREATE_UPDATE_REPLAY_NO_DUPLICATE');
        await expect(
          writer.update(f.cashier, randomUUID(), created.id, 1, patch, f.context),
        ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
        await expect(
          writer.create(
            f.cashier,
            createKey,
            f.draftInput({ fulfillment_type: 'DELIVERY' }),
            f.context,
          ),
        ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
        await expect(
          reader.detail({ ...f.cashier, companyId: randomUUID() }, created.id),
        ).rejects.toMatchObject({ code: 'FORBIDDEN' });
        expect(await fingerprints(restored)).toEqual(before);
        checks.push('STALE_CHANGED_RETRY_WRONG_TENANT_DENIED_WITHOUT_WRITE');
        const next = await writer.create(f.cashier, randomUUID(), input, f.context);
        expect(next.document_no).toBe('DEMO-SAL-000002');
        expect(next.id).not.toBe(created.id);
        checks.push('NEXT_DOCUMENT_SEQUENCE_CONTINUES_WITHOUT_REUSE');
        const sourceAddress = new URL(process.env.PRICING_TEST_DATABASE_URL!);
        sourceAddress.port = ownedAfter.port;
        sourceAfter = createDatabase(createPool(sourceAddress.toString()));
        await SalesDraftRuntime.verifiedDemo(sourceAfter, sourceAddress.toString(), run);
        expect(await fingerprints(sourceAfter)).toEqual(before);
        checks.push('SOURCE_ALL_TABLES_UNCHANGED_AFTER_TARGET_WRITE');
        proof.sourceUnchanged = true;
        proof.result = 'PASS';
      } finally {
        await restored?.destroy();
        await sourceAfter?.destroy();
        if (!sourceClosed) await pg.close();
        proof.poolsClosed = true;
        await writeFile(
          join(output, 'restart-recovery-proof.json'),
          JSON.stringify(proof, null, 2),
        );
      }
    }, 120000);
  },
);
