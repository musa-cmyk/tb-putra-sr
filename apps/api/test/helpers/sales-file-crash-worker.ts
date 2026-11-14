import 'reflect-metadata';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { readFile, writeFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { createPool, createDatabase } from '@tbpsr/database';
import { sql } from 'kysely';
import type { SalesFilesRuntime } from '../../src/modules/sales/sales-files.runtime.js';
import type { SalesFileRow } from '../../src/modules/sales/sales-file.service.js';

const run = process.env.LOCAL024_RUN!,
  output = process.env.LOCAL024_OUTPUT!,
  address = process.env.PRICING_TEST_DATABASE_URL!;
assert.match(run, /^\d{17}_[a-f0-9]{6}$/);
assert.equal(resolve(output), resolve(process.cwd(), '.local/local024-native', run));
const db = createDatabase(createPool(address)),
  checks: string[] = [],
  proof = {
    result: 'FAIL',
    run,
    checks,
    intakeId: '',
    attachmentId: '',
    crashedWorkerPid: 0,
    ownedStopped: [] as string[],
    bytesRetained: false,
  };
let child: ChildProcess | undefined,
  logs = '',
  phase = 'setup';
let owned: Awaited<ReturnType<SalesFilesRuntime['ownedScans']>> = [];
const docker = (args: string[]) => {
  const r = spawnSync(process.env.LOCAL024_DOCKER!, ['--context', 'desktop-linux', ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
    maxBuffer: 524288,
  });
  if (r.status !== 0) throw Error('Operasi container milik tes gagal.');
  return r.stdout;
};
try {
  const url = new URL(address);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/pricing_test_local024_' + run);
  const marker = JSON.parse(
    (
      await sql<{
        marker: string;
      }>`SELECT shobj_description(oid,'pg_database') marker FROM pg_database WHERE datname=current_database()`.execute(
        db,
      )
    ).rows[0]!.marker,
  ) as { purpose: string; run: string };
  assert.equal(marker.purpose, 'local024-draft-disposable');
  assert.equal(marker.run, run);
  const uploaded = JSON.parse(
    await readFile(join(output, 'sales-file-uploaded-phase.json'), 'utf8'),
  ) as { run: string; intakeId: string };
  assert.equal(uploaded.run, run);
  proof.intakeId = uploaded.intakeId;
  const row = (
    await sql<SalesFileRow>`SELECT * FROM sales_demo_file_intents WHERE id=${uploaded.intakeId}`.execute(
      db,
    )
  ).rows[0]!;
  assert.equal(row.status, 'QUEUED');
  const actor = {
    companyId: row.company_id,
    userId: row.created_by,
    sessionId: row.maker_session_id,
    securityEpoch: row.maker_security_epoch,
    requestId: randomUUID(),
  };
  assert.match(row.storage_key, /^[a-f0-9-]{36}\/[a-f0-9-]{36}\.blob$/);
  const file = resolve(
    process.cwd(),
    '.local/demo-sales-files',
    run,
    'objects',
    ...row.storage_key.split('/'),
  );
  assert.equal(await realpath(file), file);
  const expected = { sha256: row.sha256, byte_size: Number(row.byte_size) },
    original = await readFile(file);
  assert.equal(original.length, expected.byte_size);
  assert.equal(createHash('sha256').update(original).digest('hex'), expected.sha256);
  const activeScans = () => {
    const ids = docker([
      'ps',
      '--filter',
      'label=tbpsr.purpose=demo-scanner',
      '--filter',
      'label=tbpsr.review-run=' + run,
      '--format',
      '{{.ID}}',
    ])
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
    return ids.map((id) => {
      assert.match(id, /^[a-f0-9]{12,64}$/);
      const info = JSON.parse(
        docker([
          'inspect',
          id,
          '--format',
          '{"image":{{json .Config.Image}},"network":{{json .HostConfig.NetworkMode}},"mounts":{{json .Mounts}}}',
        ]),
      ) as {
        image: string;
        network: string;
        mounts: { Source: string; Destination: string; RW: boolean; Type: string; Name?: string }[];
      };
      assert.equal(
        info.image,
        'clamav/clamav@sha256:705e0723f02fc13bf6e5e8a8e13a8c44420acf5e7ed06dfa2197081da00c7a73',
      );
      assert.equal(info.network, 'none');
      const input = info.mounts.find((m) => m.Destination === '/source.bin');
      assert.ok(input);
      assert.equal(input.RW, false);
      const expectedSource = file
        .replaceAll('\\', '/')
        .replace(
          /^([A-Za-z]):/,
          (_all: string, drive: string) => '/run/desktop/mnt/host/' + drive.toLowerCase(),
        );
      assert.equal(input.Source, expectedSource);
      return { id, running: true, exitCode: 0, source: input.Source };
    });
  };
  try {
    await writeFile(join(output, 'crash-original.png'), original, { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    assert.deepEqual(await readFile(join(output, 'crash-original.png')), original);
  }
  phase = 'child-scanning';
  global.gc?.();
  const bundled = process.env.ATT_SALES_SCAN_BUNDLE!;
  assert.ok(
    resolve(bundled).startsWith(resolve(process.cwd(), '.local/sales-scan-worker-build') + '\\'),
  );
  child = spawn(
    process.execPath,
    ['--expose-gc', '--max-old-space-size=128', '--optimize-for-size', bundled],
    {
      cwd: process.cwd(),
      env: { ...process.env, ATT_SALES_PHASE: 'scan' },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  child.stdout?.on('data', (v) => (logs += String(v)));
  child.stderr?.on('data', (v) => (logs += String(v)));
  proof.crashedWorkerPid = child.pid!;
  const ended = new Promise<void>((done) => child!.once('exit', () => done()));
  const deadline = Date.now() + 60000;
  for (;;) {
    if (child.exitCode !== null) throw Error('Worker berakhir sebelum crash dapat diuji.');
    const current = (
      await sql<{
        status: string;
      }>`SELECT status FROM sales_demo_file_intents WHERE id=${row.id}`.execute(db)
    ).rows[0]!;
    if (current.status === 'SCANNING') {
      await db.transaction().execute(async (trx) => {
        const result = await sql<{
          locked: boolean;
        }>`SELECT pg_try_advisory_xact_lock(hashtextextended(${'SALES.DEMO.FILE.SCAN:' + actor.companyId + ':' + row.id},0)) locked`.execute(
          trx,
        );
        assert.equal(result.rows[0]!.locked, false);
      });
      checks.push('LIVE_WORKER_RECOVERY_DENIED');
      owned = activeScans();
      if (owned.some((scan) => scan.running)) break;
    }
    if (Date.now() > deadline) throw Error('Scanner belum siap; tidak mematikan proses lain.');
    await new Promise((done) => setTimeout(done, 150));
  }
  phase = 'kill-owned-worker';
  child.kill('SIGKILL');
  await ended;
  checks.push('ACTUAL_OWNED_NODE_WORKER_KILLED_DURING_SCANNING');
  const { SalesDraftRuntime } = await import('../../src/modules/sales/sales-draft-runtime.js');
  const { SalesFilesRuntime } = await import('../../src/modules/sales/sales-files.runtime.js');
  const { SalesFileService } = await import('../../src/modules/sales/sales-file.service.js');
  const { AccessPolicyService } =
    await import('../../src/modules/identity-access/access-policy.service.js');
  const { AuditService } = await import('../../src/modules/audit/audit.service.js');
  const { OutboxService } = await import('../../src/modules/outbox/outbox.service.js');
  const { IdempotencyService } =
    await import('../../src/modules/idempotency/idempotency.service.js');
  const { ApprovalReadService } =
    await import('../../src/modules/approvals/approval-read.service.js');
  const { ApprovalSubjectAdapterRegistry } =
    await import('../../src/modules/approvals/approval-subject-adapter.js');
  const { prepareSalesScanPhase } = await import('./sales-scan-phase.js');
  const runtime = await SalesDraftRuntime.verifiedDemo(db, address, run),
    files = await SalesFilesRuntime.verifiedDemo(
      db,
      address,
      run,
      process.env.TBPSR_DEMO_CLAM_VOLUME!,
    );
  const access = new AccessPolicyService(db),
    registry = new ApprovalSubjectAdapterRegistry(),
    service = new SalesFileService(
      db,
      access,
      new AuditService(),
      new OutboxService(),
      new IdempotencyService(),
      new ApprovalReadService(db, registry, access),
      runtime,
      files,
    );
  phase = 'scanner-still-active';
  await assert.rejects(
    service.recoverInterrupted(actor, row.id),
    (e: unknown) => !!e && typeof e === 'object' && 'status' in e && e.status === 409,
  );
  checks.push('DEAD_WORKER_BUT_RUNNING_SCANNER_RECOVERY_DENIED');
  for (const scan of await files.ownedScans(row.storage_key, expected))
    if (scan.running) {
      docker(['stop', '--time', '1', scan.id]);
      proof.ownedStopped.push(scan.id);
    }
  phase = 'recover';
  assert.equal(
    (
      await sql<{
        n: string;
      }>`SELECT count(*)::text n FROM attachments WHERE owning_id=${row.sales_order_id}`.execute(db)
    ).rows[0]!.n,
    '0',
  );
  const before = (
    await sql<{
      n: string;
    }>`SELECT count(*)::text n FROM audit_logs WHERE entity_id=${row.id} AND action='sales.file.interrupted'`.execute(
      db,
    )
  ).rows[0]!.n;
  const failed = await service.recoverInterrupted(actor, row.id);
  assert.equal(failed.status, 'FAILED');
  assert.equal(failed.failure_code, 'SCAN_INTERRUPTED');
  assert.deepEqual(await service.recoverInterrupted(actor, row.id), failed);
  const after = (
    await sql<{
      n: string;
    }>`SELECT count(*)::text n FROM audit_logs WHERE entity_id=${row.id} AND action='sales.file.interrupted'`.execute(
      db,
    )
  ).rows[0]!.n;
  assert.equal(Number(after) - Number(before), 1);
  checks.push(
    'SCANNING_TO_FAILED_ATOMIC_NO_ACCEPTED_ATTACHMENT',
    'RECOVERY_EXACT_REPLAY_ONE_AUDIT',
  );
  await service.queue(actor, randomUUID(), row.id, {
    branch_id: row.branch_id,
    warehouse_id: row.warehouse_id,
    counter_id: row.counter_id,
  });
  phase = 'rescan';
  await prepareSalesScanPhase();
  const accepted = await service.process(actor, row.id);
  assert.equal(accepted.status, 'CLEAN');
  proof.attachmentId = accepted.attachment_id!;
  assert.deepEqual(await files.get(row.storage_key, expected), original);
  proof.bytesRetained = true;
  const scans = await files.ownedScans(row.storage_key, expected);
  assert.ok(scans.some((scan) => !scan.running && scan.exitCode === 0));
  const engineProof = [];
  for (const scan of scans) {
    const text = docker(['logs', scan.id]);
    const file = 'crash-scan-' + scan.id.slice(0, 12) + '.log';
    await writeFile(join(output, file), text, { flag: 'wx' });
    engineProof.push({
      id: scan.id,
      running: scan.running,
      exitCode: scan.exitCode,
      log: file,
      sha256: createHash('sha256').update(text).digest('hex'),
    });
    if (scan.exitCode === 0) {
      assert.match(text, /Verification OK\./);
      assert.match(text, /\/source\.bin: OK/);
    }
  }
  await writeFile(
    join(output, 'sales-file-crash-container-proof.json'),
    JSON.stringify(engineProof, null, 2),
    { flag: 'wx' },
  );
  checks.push('FRESH_QUEUE_REAL_RESCAN_CLEAN', 'ORIGINAL_BYTES_AND_METADATA_RETAINED');
  proof.result = 'PASS';
} catch (error) {
  (proof as typeof proof & { phase?: string; error?: string }).phase = phase;
  (proof as typeof proof & { error?: string }).error =
    error instanceof Error ? error.message : 'Gagal';
  process.exitCode = 1;
} finally {
  if (child && child.exitCode === null) child.kill('SIGKILL');
  for (const scan of owned)
    try {
      const state = docker(['inspect', scan.id, '--format', '{{.State.Running}}']).trim();
      if (state === 'true') {
        docker(['stop', '--time', '1', scan.id]);
        proof.ownedStopped.push(scan.id);
      }
    } catch {
      /* hanya id hasil verifikasi ownership sendiri */
    }
  await db.destroy();
  await writeFile(join(output, 'sales-file-crash-child.log'), logs);
  await writeFile(join(output, 'sales-file-crash-proof.json'), JSON.stringify(proof, null, 2));
  console.log(JSON.stringify({ result: proof.result, phase, checks: checks.length }));
}
