import 'reflect-metadata';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { type Database } from '@tbpsr/database';
import { sql } from 'kysely';
import { describe, it, expect } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesOrderApprovalFixture } from '../helpers/sales-order-approval.fixture.js';
import { salesApprovalRecoveryServices } from '../helpers/sales-order-approval-recovery-services.js';
import { manualProposalHash } from '../../src/modules/pricing/manual-price.contract.js';

describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL025-P7 recovery G2', () => {
  it('kill/commit/replay, restart PG dan restore ke database baru mempertahankan histori', async () => {
    const run = process.env.LOCAL024_RUN!,
      output = process.env.LOCAL024_OUTPUT!,
      root = process.cwd(),
      docker = process.env.LOCAL024_DOCKER!,
      name = process.env.LOCAL024_CONTAINER!;
    const proof = {
      result: 'FAIL',
      checks: [] as string[],
      workers: [] as { command: string; phase: string; pid: number; killed: boolean }[],
      resources: [] as unknown[],
      tables: 0,
      postgresRestart: false,
      backupRestore: false,
      sourcePreserved: false,
      ownedClosed: false,
      backup: null as null | {
        file: string;
        sha256: string;
        restoreDatabase: string;
        excludedDatabaseMetadataEntries: number;
      },
    };
    let pg: Awaited<ReturnType<typeof local024Postgres>> | undefined,
      child: ChildProcess | undefined,
      restored: Awaited<ReturnType<typeof salesApprovalRecoveryServices>> | undefined,
      logs = '';
    const sha = (v: Uint8Array) => createHash('sha256').update(v).digest('hex');
    const capacity = (phase: string, incrementalGiB = 1) => {
      const r = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "$ErrorActionPreference='Stop';$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory;@{available=[long]$m.AvailableBytes;committed=[long]$m.CommittedBytes;limit=[long]$m.CommitLimit;freeC=[long](Get-PSDrive C).Free;freeD=[long](Get-PSDrive D).Free}|ConvertTo-Json -Compress",
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 15000 },
      );
      if (r.status !== 0) throw Error('Guard recovery tidak tersedia.');
      const m = JSON.parse(r.stdout) as {
        available: number;
        committed: number;
        limit: number;
        freeC: number;
        freeD: number;
      };
      proof.resources.push({ phase, incrementalGiB, reserveGiB: 1, ...m });
      if (
        m.available < (incrementalGiB + 1) * 1024 ** 3 ||
        m.committed / m.limit >= 0.9 ||
        m.freeD < 10 * 1024 ** 3 ||
        19466752000 - m.freeD > 7 * 1024 ** 3 ||
        m.freeC < 12 * 1024 ** 3 ||
        23016873984 + 4127875072 - m.freeC > 5 * 1024 ** 3
      )
        throw Error('Batas kapasitas recovery terlampaui.');
    };
    const raw = (args: string[], input?: string) =>
      spawnSync(docker, ['--context', 'desktop-linux', ...args], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30000,
        ...(input ? { input } : {}),
      });
    const d = (args: string[], input?: string) => {
      const r = raw(args, input);
      if (r.status !== 0) throw Error('Operasi kontainer milik recovery belum berhasil.');
      return r.stdout.trim();
    };
    try {
      const copy = JSON.parse(
        await readFile('.local/sales-approval-recovery-build-current.json', 'utf8'),
      ) as { file: string; manifest: string };
      if (
        !resolve(copy.file).startsWith(resolve(root, '.local/sales-approval-recovery-build') + '\\')
      )
        throw Error('Worker di luar checkout.');
      const manifest = JSON.parse(await readFile(copy.manifest, 'utf8')) as {
        sha256: string;
        inputs: { path: string; sha256: string }[];
      };
      expect(sha(await readFile(copy.file))).toBe(manifest.sha256);
      for (const input of manifest.inputs)
        expect(sha(await readFile(input.path))).toBe(input.sha256);
      pg = await local024Postgres();
      const f = await salesOrderApprovalFixture(pg.database);
      const tables = (
        await sql<{
          table_name: string;
        }>`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`.execute(
          f.db,
        )
      ).rows.map((r) => r.table_name);
      proof.tables = tables.length;
      expect(tables).toHaveLength(97);
      const snap = async (db: Database) => {
        const hashes: Record<string, string> = {};
        for (const t of tables)
          hashes[t] = manualProposalHash(
            (
              await sql`SELECT to_jsonb(t) row FROM ${sql.table(t)} t ORDER BY to_jsonb(t)::text`.execute(
                db,
              )
            ).rows,
          );
        return hashes;
      };
      const clean: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env))
        if (
          v &&
          /^(path|pathext|systemroot|windir|comspec|temp|tmp|userprofile|localappdata|appdata|programfiles|programdata|LOCAL024_RUN|LOCAL024_OUTPUT|PRICING_TEST_DATABASE_URL|PRICING_TEST_DISPOSABLE)$/i.test(
            k,
          )
        )
          clean[k] = v;
      const cases = [] as {
        command: 'SUBMIT' | 'RETURN' | 'APPROVE' | 'REVISE' | 'CANCEL';
        id: string;
        requestId: string | null;
        actor: typeof f.cashier | typeof f.checker;
        key: string;
        input: Record<string, unknown>;
        receipt?: unknown;
      }[];
      for (const command of process.env.LOCAL025_APPROVAL_TEST_MODE === 'recovery-submit'
        ? (['SUBMIT'] as const)
        : (['SUBMIT', 'RETURN', 'APPROVE', 'REVISE', 'CANCEL'] as const)) {
        const { order, proposal } = await f.prepareOrder(true);
        let requestId: string | null = null;
        if (command !== 'SUBMIT') {
          const pending = (await f.approvalConfirm.confirm(
            f.cashier,
            randomUUID(),
            order.id,
            { expected_version: 1, manual_proposal_id: proposal.id },
            f.context,
          )) as { approval_request_id: string };
          requestId = pending.approval_request_id;
          if (command === 'REVISE' || command === 'CANCEL')
            await f.actions.record(f.checker, requestId, randomUUID(), {
              action: command === 'REVISE' ? 'REJECT' : 'CANCEL',
              expectedVersion: 1,
              comment: 'Request terminal canonical sebelum recovery proses',
            });
        }
        const key = randomUUID(),
          actor = command === 'RETURN' || command === 'APPROVE' ? f.checker : f.cashier,
          input =
            command === 'SUBMIT'
              ? { expected_version: 1, manual_proposal_id: proposal.id }
              : {
                  expected_version: 2,
                  approval_request_id: requestId,
                  resolution: command,
                  note: 'Recovery proses sintetis',
                  ...(command === 'CANCEL' ? { reason_code_id: f.cancelReason } : {}),
                };
        cases.push({ command, id: order.id, requestId, actor, key, input });
        await writeFile(
          join(output, 'sales-order-approval-recovery-state.json'),
          JSON.stringify({
            run,
            actor,
            context: f.context,
            id: order.id,
            key,
            requestId,
            command,
            input,
          }),
        );
        const before = await snap(f.db);
        const start = (phase: string) => {
          capacity(command + '_' + phase);
          child = spawn(process.execPath, [copy.file, phase], {
            cwd: root,
            env: clean,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          child.stdout?.on('data', (v) => {
            logs += String(v);
          });
          child.stderr?.on('data', () => {
            logs += '[stderr worker tidak disimpan]\n';
          });
          if (!child.pid) throw Error('PID worker tidak tersedia.');
          proof.workers.push({ command, phase, pid: child.pid, killed: false });
          return child;
        };
        type Marker = {
          run: string;
          command: string;
          phase: string;
          workerPid: number;
          backendPid: number;
          orderId: string;
          receiptHash: string | null;
        };
        const marker = async (phase: string) => {
          const deadline = Date.now() + 30000;
          for (;;) {
            try {
              return JSON.parse(
                await readFile(
                  join(output, `sales-order-approval-recovery-${command}-${phase}.json`),
                  'utf8',
                ),
              ) as Marker;
            } catch {
              /* tunggu marker nyata */
            }
            if (
              !child ||
              child.exitCode !== null ||
              child.signalCode !== null ||
              Date.now() > deadline
            )
              throw Error('Fault point G2 belum tercapai.');
            await new Promise((done) => setTimeout(done, 50));
          }
        };
        const kill = async (m: Marker) => {
          expect(m).toMatchObject({ run, command, orderId: order.id, workerPid: child!.pid });
          const ended = new Promise<void>((done) => child!.once('exit', () => done()));
          child!.kill('SIGKILL');
          await ended;
          proof.workers.at(-1)!.killed = true;
          const deadline = Date.now() + 10000;
          while (
            (await sql`SELECT pid FROM pg_stat_activity WHERE pid=${m.backendPid}`.execute(f.db))
              .rows.length
          ) {
            if (Date.now() > deadline) throw Error('Koneksi worker belum selesai rollback.');
            await new Promise((done) => setTimeout(done, 50));
          }
        };
        start('BEFORE_COMMIT');
        const pre = await marker('BEFORE_COMMIT');
        expect(
          (
            await sql<{
              state: string;
            }>`SELECT state FROM pg_stat_activity WHERE pid=${pre.backendPid}`.execute(f.db)
          ).rows[0]!.state,
        ).toBe('idle in transaction');
        await kill(pre);
        expect(await snap(f.db)).toEqual(before);
        proof.checks.push(command + '_KILL_BEFORE_COMMIT_ALL97_ROLLBACK');
        start('AFTER_COMMIT');
        const post = await marker('AFTER_COMMIT'),
          scope =
            command === 'RETURN' || command === 'APPROVE'
              ? 'F0B.CTL-03'
              : command === 'SUBMIT'
                ? 'sales.order.confirm'
                : 'sales.order.approval_recovery';
        const receipt = (
          await sql<{
            response_json: unknown;
          }>`SELECT response_json FROM idempotency_keys WHERE company_id=${f.company} AND scope=${scope} AND key_value=${key}`.execute(
            f.db,
          )
        ).rows[0]!.response_json;
        expect(manualProposalHash(receipt)).toBe(post.receiptHash);
        cases.at(-1)!.receipt = receipt;
        await kill(post);
        proof.checks.push(command + '_KILL_AFTER_COMMIT_BEFORE_RESPONSE');
        const committed = await snap(f.db),
          replay = start('REPLAY');
        expect(await new Promise<number | null>((done) => replay.once('exit', done))).toBe(0);
        const result = JSON.parse(
          await readFile(
            join(output, `sales-order-approval-recovery-${command}-REPLAY.json`),
            'utf8',
          ),
        ) as { receipt: unknown };
        expect(result.receipt).toEqual(receipt);
        expect(await snap(f.db)).toEqual(committed);
        proof.checks.push(command + '_NEW_PROCESS_EXACT_REPLAY_ALL97_UNCHANGED');
      }
      const committed = await snap(f.db);
      if (name !== 'tbpsr-local024-' + run || !docker.endsWith('docker.exe'))
        throw Error('Kontainer bukan milik kampanye.');
      const labels = JSON.parse(
        d(['inspect', '--format', '{{json .Config.Labels}}', name]),
      ) as Record<string, string>;
      expect(labels['tbpsr.purpose']).toBe('local024-draft-disposable');
      expect(labels['tbpsr.review-run']).toBe(run);
      await pg.close();
      pg = undefined;
      d(['stop', '--time', '10', name]);
      capacity('sebelum-restart-PG', 2);
      d(['start', name]);
      const ports = JSON.parse(
        d(['inspect', '--format', '{{json .NetworkSettings.Ports}}', name]),
      ) as Record<string, { HostIp: string; HostPort: string }[]>;
      const port = ports['5432/tcp'];
      if (port?.length !== 1 || port[0]!.HostIp !== '127.0.0.1')
        throw Error('Binding restart bukan loopback.');
      const address = new URL(process.env.PRICING_TEST_DATABASE_URL!);
      if (address.pathname !== '/pricing_test_local024_' + run || address.hostname !== '127.0.0.1')
        throw Error('Target restart berbeda.');
      address.port = port[0]!.HostPort;
      process.env.PRICING_TEST_DATABASE_URL = address.href;
      const deadline = Date.now() + 30000;
      while (
        raw(['exec', name, 'pg_isready', '-U', 'demo_test', '-d', address.pathname.slice(1)])
          .status !== 0
      ) {
        if (Date.now() > deadline) throw Error('PG restart belum siap.');
        await new Promise((done) => setTimeout(done, 100));
      }
      pg = await local024Postgres();
      expect(await snap(pg.database)).toEqual(committed);
      proof.postgresRestart = true;
      proof.checks.push('PG_RESTART_ALL97_IDENTICAL');
      capacity('sebelum-backup-restore-target-baru', 0);
      const dump = '/tmp/local025-g2-' + run + '.dump',
        backupFile = join(output, 'synthetic-g2-backup.dump');
      d([
        'exec',
        name,
        'pg_dump',
        '-U',
        'demo_test',
        '--no-owner',
        '--no-acl',
        '-Fc',
        '-f',
        dump,
        '-d',
        address.pathname.slice(1),
      ]);
      d(['cp', name + ':' + dump, backupFile]);
      const restoreRun =
          new Date().toISOString().replace(/\D/g, '').slice(0, 17) +
          '_' +
          randomUUID().replaceAll('-', '').slice(0, 6),
        restoreDatabase = 'pricing_test_local024_' + restoreRun;
      if (
        !/^pricing_test_local024_\d{17}_[a-f0-9]{6}$/.test(restoreDatabase) ||
        restoreDatabase === address.pathname.slice(1)
      )
        throw Error('Nama target restore tidak aman.');
      d(['exec', name, 'createdb', '-U', 'demo_test', restoreDatabase]);
      d(
        [
          'exec',
          '-i',
          name,
          'psql',
          '-U',
          'demo_test',
          '-d',
          restoreDatabase,
          '-v',
          'ON_ERROR_STOP=1',
        ],
        `COMMENT ON DATABASE "${restoreDatabase}" IS '${JSON.stringify({ purpose: 'local024-draft-disposable', run: restoreRun })}';`,
      );
      const entries = d(['exec', name, 'pg_restore', '--list', dump]).split(/\r?\n/),
        excluded = entries.filter((line) =>
          /^\d+;.*\s(?:DATABASE|DATABASE PROPERTIES|COMMENT - DATABASE)\s/.test(line),
        ),
        list = entries.filter((line) => !excluded.includes(line)).join('\n') + '\n';
      await writeFile(join(output, 'synthetic-g2-restore-list.txt'), list);
      d(
        [
          'exec',
          '-i',
          name,
          'pg_restore',
          '-U',
          'demo_test',
          '--exit-on-error',
          '--no-owner',
          '--no-acl',
          '--use-list=/dev/stdin',
          '-d',
          restoreDatabase,
          dump,
        ],
        list,
      );
      const restoreUrl = new URL(address);
      restoreUrl.pathname = '/' + restoreDatabase;
      restored = await salesApprovalRecoveryServices(restoreUrl.href, restoreRun);
      expect(await snap(restored.database)).toEqual(committed);
      const last = cases.find((c) => c.command === 'CANCEL') ?? cases.at(-1)!;
      expect(
        last.command === 'SUBMIT'
          ? await restored.confirm.confirm(last.actor, last.key, last.id, last.input, f.context)
          : await restored.approvals.recover(last.actor, last.key, last.id, last.input, f.context),
      ).toEqual(last.receipt);
      expect(await snap(restored.database)).toEqual(committed);
      expect(await snap(pg.database)).toEqual(committed);
      proof.backupRestore = true;
      proof.sourcePreserved = true;
      proof.backup = {
        file: backupFile,
        sha256: sha(await readFile(backupFile)),
        restoreDatabase,
        excludedDatabaseMetadataEntries: excluded.length,
      };
      proof.checks.push('LOGICAL_BACKUP_RESTORE_NEW_OWNED_DATABASE_ALL97_IDENTICAL');
      proof.checks.push('RESTORED_G2_EXACT_REPLAY_AND_SOURCE_UNCHANGED');
      proof.result = 'PASS';
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) {
        const ended = new Promise<void>((done) => child!.once('exit', () => done()));
        child.kill('SIGKILL');
        await ended;
      }
      await restored?.close();
      await pg?.close();
      proof.ownedClosed = true;
      await writeFile(
        join(output, 'sales-order-approval-recovery-proof.json'),
        JSON.stringify(proof, null, 2),
      );
      await writeFile(join(output, 'sales-order-approval-worker-output.txt'), logs);
    }
  }, 360000);
});
