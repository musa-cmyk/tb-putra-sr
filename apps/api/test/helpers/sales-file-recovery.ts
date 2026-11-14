import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile, readdir, lstat, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createPool, createDatabase, verifyMigrations, type Database } from '@tbpsr/database';
import { sql } from 'kysely';
import { expect } from 'vitest';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { ApprovalReadService } from '../../src/modules/approvals/approval-read.service.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { PricingService } from '../../src/modules/pricing/pricing.service.js';
import { PricingResolverService } from '../../src/modules/pricing/pricing-resolver.service.js';
import { SalesManualLimitService } from '../../src/modules/sales/sales-manual-limit.service.js';
import { SalesManualPriceService } from '../../src/modules/sales/sales-manual-price.service.js';
import { SalesManualPriceApprovalAdapter } from '../../src/modules/sales/sales-manual-price-approval.adapter.js';
import { SalesDraftRuntime } from '../../src/modules/sales/sales-draft-runtime.js';
import { SalesFilesRuntime } from '../../src/modules/sales/sales-files.runtime.js';
import { SalesFileService } from '../../src/modules/sales/sales-file.service.js';
import type { SalesFileBrowserFixture } from './sales-file-phase-state.js';

const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
async function fingerprints(db: Database) {
  const names = (
    await sql<{
      tablename: string;
    }>`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`.execute(db)
  ).rows;
  const result = [];
  for (const { tablename } of names) {
    const rows = (
      await sql`SELECT to_jsonb(t) data FROM ${sql.table(tablename)} t ORDER BY to_jsonb(t)::text`.execute(
        db,
      )
    ).rows;
    result.push({ table: tablename, count: rows.length, sha256: hash(JSON.stringify(rows)) });
  }
  return result;
}
export async function recoverSalesFiles(
  f: SalesFileBrowserFixture,
  output: string,
  accepted: { attachmentId: string; approvalId: string },
) {
  const run = process.env.LOCAL024_RUN!,
    container = 'tbpsr-local024-' + run,
    source = 'pricing_test_local024_' + run;
  const docker = process.env.LOCAL024_DOCKER!,
    proof = {
      result: 'FAIL',
      checks: [] as string[],
      files: [] as { key: string; sha256: string; byte_size: number }[],
      source,
      target: '',
      tables: 0,
      migrations: 0,
    };
  let restored: Database | undefined;
  const d = (args: string[], input?: Buffer | string) => {
    const r = spawnSync(docker, ['--context', 'desktop-linux', ...args], {
      input,
      encoding: null,
      windowsHide: true,
      timeout: 90000,
      maxBuffer: 32 * 1024 * 1024,
    });
    if (r.status !== 0)
      throw Error('Operasi backup/restore sintetis gagal; rincian koneksi tidak dicetak.');
    return r.stdout;
  };
  const exec = (args: string[], input?: Buffer | string) =>
    d(['exec', ...(input === undefined ? [] : ['-i']), container, ...args], input);
  try {
    if (
      f.fileRuntime.run !== run ||
      resolve(output) !== resolve(process.cwd(), '.local/local024-native', run) ||
      (await lstat(f.fileRuntime.root)).isSymbolicLink() ||
      (await realpath(f.fileRuntime.root)) !== resolve(f.fileRuntime.root)
    )
      throw Error('Namespace rehearsal tidak sah.');
    const infos = JSON.parse(d(['inspect', container]).toString()) as {
      Config: { Labels: Record<string, string> };
      Mounts: { Type: string; Name: string }[];
      NetworkSettings: { Ports: Record<string, { HostIp: string; HostPort: string }[]> };
    }[];
    const info = infos[0]!;
    if (
      !/^\d{17}_[a-f0-9]{6}$/.test(run) ||
      info.Config.Labels['tbpsr.purpose'] !== 'local024-draft-disposable' ||
      info.Config.Labels['tbpsr.review-run'] !== run ||
      info.Mounts.length !== 1 ||
      info.Mounts[0]!.Name !== container + '-data' ||
      info.NetworkSettings.Ports['5432/tcp']?.[0]?.HostIp !== '127.0.0.1'
    )
      throw Error('Ownership target backup tidak sah');
    const pendingOrder = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
    const pendingIntent = await f.salesFiles.presign(
      f.cashier,
      randomUUID(),
      pendingOrder.id,
      1,
      f.fileInput,
      f.context,
    );
    const uploadUrl = new URL(pendingIntent.upload_url, 'http://localhost');
    await f.salesFiles.upload(
      f.cashier,
      pendingIntent.id,
      f.png,
      Number(uploadUrl.searchParams.get('until')),
      uploadUrl.searchParams.get('signature')!,
      f.context,
    );
    const pendingKey = randomUUID(),
      pendingReceipt = await f.salesFiles.queue(f.cashier, pendingKey, pendingIntent.id, f.context);
    const before = await fingerprints(f.db),
      archive = exec([
        'pg_dump',
        '-U',
        'demo_test',
        '-d',
        source,
        '--format=custom',
        '--no-owner',
        '--no-acl',
      ]);
    await writeFile(join(output, 'sales-file-recovery.dump'), archive, { flag: 'wx' });
    expect(hash(await readFile(join(output, 'sales-file-recovery.dump')))).toBe(hash(archive));
    const backupRoot = join(output, 'sales-files-backup');
    await mkdir(backupRoot, { recursive: true });
    for (const company of await readdir(f.fileRuntime.root)) {
      if (
        !/^[a-f0-9-]{36}$/.test(company) ||
        (await lstat(join(f.fileRuntime.root, company))).isSymbolicLink()
      )
        throw Error('Namespace backup tidak sah');
      for (const file of await readdir(join(f.fileRuntime.root, company))) {
        if (
          !/^[a-f0-9-]{36}\.blob$/.test(file) ||
          (await lstat(join(f.fileRuntime.root, company, file))).isSymbolicLink()
        )
          throw Error('Object backup tidak sah');
        const bytes = await readFile(join(f.fileRuntime.root, company, file)),
          key = company + '/' + file;
        await mkdir(join(backupRoot, company), { recursive: true });
        await writeFile(join(backupRoot, company, file), bytes, { flag: 'wx' });
        proof.files.push({ key, sha256: hash(bytes), byte_size: bytes.length });
      }
    }
    await writeFile(
      join(output, 'sales-files-backup-manifest.json'),
      JSON.stringify(
        { dumpSha256: hash(archive), files: proof.files, fingerprints: before },
        null,
        2,
      ),
      { flag: 'wx' },
    );
    const targetRun =
        new Date().toISOString().replace(/\D/g, '') + '_' + randomBytes(3).toString('hex'),
      target = 'pricing_test_local024_' + targetRun;
    proof.target = target;
    expect(target).not.toBe(source);
    expect(
      exec(
        ['psql', '-U', 'demo_test', '-d', source, '-tA', '-v', 'ON_ERROR_STOP=1'],
        `SELECT count(*) FROM pg_database WHERE datname='${target}';`,
      )
        .toString()
        .trim(),
    ).toBe('0');
    exec(['createdb', '-U', 'demo_test', target]);
    const archiveList = exec(['pg_restore', '--list'], archive).toString('utf8');
    const filtered = archiveList
      .split('\n')
      .filter((line) => !/^\d+;.*\b(DATABASE|DATABASE PROPERTIES)\b/.test(line))
      .join('\n');
    await writeFile(join(output, 'sales-file-restore-list.txt'), filtered, { flag: 'wx' });
    exec(['sh', '-c', 'cat > /tmp/att-sales-restore-list.txt'], filtered);
    exec(
      [
        'pg_restore',
        '-U',
        'demo_test',
        '--dbname=' + target,
        '--no-owner',
        '--no-acl',
        '--exit-on-error',
        '--use-list=/tmp/att-sales-restore-list.txt',
      ],
      archive,
    );
    exec(
      ['psql', '-U', 'demo_test', '-d', target, '-v', 'ON_ERROR_STOP=1'],
      `COMMENT ON DATABASE "${target}" IS '${JSON.stringify({ purpose: 'local024-draft-disposable', run: targetRun })}';`,
    );
    const address = new URL(process.env.PRICING_TEST_DATABASE_URL!);
    address.pathname = '/' + target;
    const pool = createPool(address.toString());
    restored = createDatabase(pool);
    await verifyMigrations(pool);
    const runtime = await SalesDraftRuntime.verifiedDemo(restored, address.toString(), targetRun),
      files = await SalesFilesRuntime.verifiedDemo(
        restored,
        address.toString(),
        targetRun,
        f.fileRuntime.volume,
      );
    expect(await fingerprints(restored)).toEqual(before);
    proof.tables = before.length;
    proof.migrations = Number(
      (await sql<{ n: string }>`SELECT count(*)::text n FROM schema_migrations`.execute(restored))
        .rows[0]!.n,
    );
    const access = new AccessPolicyService(restored),
      audit = new AuditService(),
      idem = new IdempotencyService(),
      outbox = new OutboxService(),
      registry = new ApprovalSubjectAdapterRegistry();
    const approvals = new ApprovalReadService(restored, registry, access),
      service = new SalesFileService(
        restored,
        access,
        audit,
        outbox,
        idem,
        approvals,
        runtime,
        files,
      );
    const pricing = new PricingService(restored, access, audit, idem, outbox),
      resolver = new PricingResolverService(pricing),
      limits = new SalesManualLimitService(restored, pricing, runtime);
    const manual = new SalesManualPriceService(restored, resolver, limits, runtime, service);
    new SalesManualPriceApprovalAdapter(registry, manual).onModuleInit();
    await expect(
      service.instruction(f.checker, accepted.attachmentId, f.context, accepted.approvalId),
    ).rejects.toMatchObject({ status: 409 });
    proof.checks.push('DATABASE_ONLY_WITHOUT_BYTES_DENIED');
    for (const file of proof.files) {
      const bytes = await readFile(join(backupRoot, ...file.key.split('/')));
      expect(hash(bytes)).toBe(file.sha256);
      await files.put(file.key, bytes, file);
    }
    expect(await service.queue(f.cashier, pendingKey, pendingIntent.id, f.context)).toEqual(
      pendingReceipt,
    );
    proof.checks.push('QUEUED_FILE_EXACT_REPLAY_FROM_FRESH_SERVICES');
    const instruction = await service.instruction(
        { ...f.checker, requestId: randomUUID() },
        accepted.attachmentId,
        f.context,
        accepted.approvalId,
      ),
      url = new URL(instruction.download_url, 'http://localhost');
    const bytes = await service.download(
      f.checker,
      accepted.attachmentId,
      Number(url.searchParams.get('until')),
      url.searchParams.get('signature')!,
      f.context,
      accepted.approvalId,
    );
    expect(hash(bytes)).toBe(f.fileInput.sha256);
    expect(instruction.sha256).toBe(f.fileInput.sha256);
    const snapshot = (
      await sql<{
        snapshot_json: unknown;
      }>`SELECT p.snapshot_json FROM sales_manual_price_proposals p JOIN approval_requests r ON r.company_id=p.company_id AND r.subject_id=p.id WHERE r.id=${accepted.approvalId}`.execute(
        restored,
      )
    ).rows[0]!.snapshot_json;
    expect(JSON.stringify(snapshot)).toContain(f.fileInput.sha256);
    expect(JSON.stringify(snapshot)).toContain(accepted.attachmentId);
    expect(await fingerprints(f.db)).toEqual(before);
    proof.checks.push(
      'ALL_DATABASE_TABLES_MATCH_FRESH_TARGET',
      'PRIVATE_BYTES_RESTORED_TO_NEW_NAMESPACE',
      'FRESH_SERVICES_CHECKER_DOWNLOAD_HASH_SNAPSHOT_MATCH',
      'SOURCE_DATABASE_AND_OBJECTS_RETAINED',
    );
    for (const file of proof.files)
      expect(hash(await readFile(join(f.fileRuntime.root, ...file.key.split('/'))))).toBe(
        file.sha256,
      );
    proof.result = 'PASS';
    return proof;
  } finally {
    await restored?.destroy();
    await writeFile(join(output, 'sales-file-recovery-proof.json'), JSON.stringify(proof, null, 2));
  }
}
