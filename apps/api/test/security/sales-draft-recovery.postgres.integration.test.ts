import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createPool, createDatabase, verifyMigrations, type Database } from '@tbpsr/database';
import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesDraftFixture } from '../helpers/sales-draft.fixture.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { PricingService } from '../../src/modules/pricing/pricing.service.js';
import { PricingResolverService } from '../../src/modules/pricing/pricing-resolver.service.js';
import { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import { SalesDraftRuntime } from '../../src/modules/sales/sales-draft-runtime.js';
import { SalesDraftWriteService } from '../../src/modules/sales/sales-draft-write.service.js';
import { SalesReadService } from '../../src/modules/sales/sales-read.service.js';

describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL024: backup/pemulihan target baru', () => {
  it('DRAFT, snapshot, audit, receipt dan sequence pulih; sumber utuh', async () => {
    const pg = await local024Postgres();
    let restored: Database | undefined;
    const container = process.env.LOCAL024_CONTAINER!,
      docker = process.env.LOCAL024_DOCKER!,
      output = process.env.LOCAL024_OUTPUT!;
    const proof: {
      result: string;
      source: string;
      target?: string;
      backupSha256?: string;
      tables?: number;
      sourceUnchanged?: boolean;
      idempotentReplay?: boolean;
      ownedClosed: boolean;
    } = {
      result: 'FAIL',
      source: 'pricing_test_local024_' + process.env.LOCAL024_RUN,
      ownedClosed: false,
    };
    const d = (args: string[], input?: Buffer | string) => {
      const result = spawnSync(
        docker,
        ['--context', 'desktop-linux', 'exec', ...(input ? ['-i'] : []), container, ...args],
        {
          windowsHide: true,
          encoding: undefined,
          input,
          timeout: 30000,
          maxBuffer: 32 * 1024 * 1024,
        },
      );
      if (result.status !== 0) throw Error('Operasi recovery ' + args[0] + ' gagal.');
      return result.stdout;
    };
    async function fingerprints(db: Database) {
      const tables = (
        await sql<{
          tablename: string;
        }>`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`.execute(db)
      ).rows;
      const records = [];
      for (const { tablename } of tables)
        records.push({
          table: tablename,
          ...(
            await sql<{
              count: string;
              digest: string;
            }>`SELECT count(*)::text count,md5(coalesce(string_agg(to_jsonb(t)::text,'' ORDER BY to_jsonb(t)::text),'')) digest FROM ${sql.table(tablename)} t`.execute(
              db,
            )
          ).rows[0]!,
        });
      return records;
    }
    try {
      const f = await salesDraftFixture(pg.database),
        key = randomUUID(),
        updateKey = randomUUID(),
        input = f.draftInput();
      const first = await f.writer.create(f.actor, key, input, f.context);
      const patch = {
        items: [
          { id: first.items[0]!.id, sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '2.5000' },
        ],
      };
      const updated = await f.writer.update(f.actor, updateKey, first.id, 1, patch, f.context);
      const before = await fingerprints(pg.database);
      const dump = d([
        'pg_dump',
        '-U',
        'demo_test',
        '-d',
        proof.source,
        '--format=custom',
        '--no-owner',
        '--no-acl',
      ]);
      await writeFile(join(output, 'recovery.dump'), dump);
      proof.backupSha256 = createHash('sha256').update(dump).digest('hex');
      const restoreRun =
        new Date().toISOString().replace(/\D/g, '') + '_' + randomBytes(3).toString('hex');
      const target = 'pricing_test_local024_' + restoreRun;
      proof.target = target;
      d(['createdb', '-U', 'demo_test', target]);
      // DATABASE/COMMENT DATABASE tidak boleh menyentuh sumber selama restore.
      const archiveList = d(['pg_restore', '--list'], dump).toString('utf8');
      const filtered = archiveList
        .split('\n')
        .filter((line) => !/^\d+;.*\b(DATABASE|DATABASE PROPERTIES)\b/.test(line))
        .join('\n');
      d(['sh', '-c', 'cat > /tmp/local024-restore-list.txt'], filtered);
      d(
        [
          'pg_restore',
          '-U',
          'demo_test',
          '--dbname=' + target,
          '--no-owner',
          '--no-acl',
          '--exit-on-error',
          '--use-list=/tmp/local024-restore-list.txt',
        ],
        dump,
      );
      d(
        ['psql', '-U', 'demo_test', '-d', target, '-v', 'ON_ERROR_STOP=1'],
        `COMMENT ON DATABASE "${target}" IS '${JSON.stringify({ purpose: 'local024-draft-disposable', run: restoreRun })}';`,
      );
      const address = new URL(process.env.PRICING_TEST_DATABASE_URL!);
      address.pathname = '/' + target;
      const pool = createPool(address.toString());
      restored = createDatabase(pool);
      await verifyMigrations(pool);
      expect(await fingerprints(restored)).toEqual(before);
      proof.tables = before.length;
      const runtime = await SalesDraftRuntime.verifiedDemo(
          restored,
          address.toString(),
          restoreRun,
        ),
        access = new AccessPolicyService(restored);
      const pricing = new PricingService(restored, access, f.audit, f.idempotency, f.outbox);
      const writer = new SalesDraftWriteService(
        restored,
        access,
        f.audit,
        f.idempotency,
        f.outbox,
        new PricingResolverService(pricing),
        new DocumentNumberService(f.audit),
        runtime,
      );
      const reader = new SalesReadService(restored, access, runtime);
      expect(await reader.detail(f.actor, first.id)).toMatchObject({
        id: first.id,
        document_no: first.document_no,
        version_no: 2,
        rounding_adjustment: updated.rounding_adjustment,
        grand_total: updated.grand_total,
      });
      expect(await writer.create(f.actor, key, input, f.context)).toEqual(first);
      expect(await writer.update(f.actor, updateKey, first.id, 1, patch, f.context)).toEqual(
        updated,
      );
      expect(await fingerprints(restored)).toEqual(before);
      proof.idempotentReplay = true;
      expect(await fingerprints(pg.database)).toEqual(before);
      proof.sourceUnchanged = true;
      proof.result = 'PASS';
    } finally {
      await restored?.destroy();
      await pg.close();
      proof.ownedClosed = true;
      await writeFile(join(output, 'recovery-proof.json'), JSON.stringify(proof, null, 2));
    }
  }, 120000);
});
