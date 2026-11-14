import 'reflect-metadata';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { sql } from 'kysely';
import { describe, it, expect } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesRegisteredCashFixture } from '../helpers/sales-registered-cash.fixture.js';
import { manualProposalHash } from '../../src/modules/pricing/manual-price.contract.js';

describe.skipIf(!process.env.LOCAL024_RUN)(
  'LOCAL025-P5 recovery pelanggan tunai dan release',
  () => {
    it('AC-CMD02-04 kill sebelum/sesudah commit, replay proses baru, PG restart dan rekonsiliasi', async () => {
      const output = process.env.LOCAL024_OUTPUT!,
        run = process.env.LOCAL024_RUN!,
        root = process.cwd();
      const proof = {
        result: 'FAIL',
        run,
        checks: [] as string[],
        workers: [] as { command: string; phase: string; pid: number; killed: boolean }[],
        resources: [] as unknown[],
        tables: 0,
        postgresRestart: false,
        backupRestore: false,
      };
      let pg: Awaited<ReturnType<typeof local024Postgres>> | undefined,
        child: ChildProcess | undefined,
        logs = '';
      const sha = (v: Uint8Array) => createHash('sha256').update(v).digest('hex');
      const capacity = (phase: string, incrementalGiB = 1) => {
        const r = spawnSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            "$ErrorActionPreference='Stop';$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory;@{available=[long]$m.AvailableBytes;committed=[long]$m.CommittedBytes;limit=[long]$m.CommitLimit}|ConvertTo-Json -Compress",
          ],
          { encoding: 'utf8', windowsHide: true, timeout: 15000 },
        );
        if (r.status !== 0) throw Error('Guard recovery tidak tersedia.');
        const m = JSON.parse(r.stdout) as { available: number; committed: number; limit: number };
        proof.resources.push({ phase, incrementalGiB, reserveGiB: 1, ...m });
        if (m.available < (incrementalGiB + 1) * 1024 ** 3 || m.committed / m.limit >= 0.9)
          throw Error('RAM tambahan recovery tidak cukup.');
      };
      try {
        const copy = JSON.parse(
          await readFile(join(root, '.local/sales-registered-recovery-build-current.json'), 'utf8'),
        ) as { file: string; manifest: string };
        if (
          !resolve(copy.file).startsWith(
            resolve(root, '.local/sales-registered-recovery-build') + '\\',
          )
        )
          throw Error('Worker di luar kampanye.');
        const manifest = JSON.parse(await readFile(copy.manifest, 'utf8')) as {
          sha256: string;
          inputs: { path: string; sha256: string }[];
        };
        expect(sha(await readFile(copy.file))).toBe(manifest.sha256);
        for (const input of manifest.inputs)
          expect(sha(await readFile(join(root, input.path)))).toBe(input.sha256);
        pg = await local024Postgres();
        const f = await salesRegisteredCashFixture(pg.database);
        await f.activatePrices();
        const policy = await f.policy.create(
          f.actor,
          randomUUID(),
          f.policyInput({ effective_from: new Date(Date.now() + 2000).toISOString() }),
        );
        const activation = await f.activateReservationPolicy(policy);
        const wait = new Date(activation.row.effective_from).getTime() - Date.now() + 25;
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        const order = await f.writer.create(
          f.cashier,
          randomUUID(),
          f.draftInput({ fulfillment_type: 'DELIVERY', customer_id: f.customer.id }),
          f.context,
        );
        const tables = (
          await sql<{
            table_name: string;
          }>`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`.execute(
            f.db,
          )
        ).rows.map((r) => r.table_name);
        proof.tables = tables.length;
        const snap = async () => {
          const result: Record<string, unknown[]> = {};
          for (const t of tables)
            result[t] = (
              await sql`SELECT to_jsonb(t) row FROM ${sql.table(t)} t ORDER BY to_jsonb(t)::text`.execute(
                pg!.database,
              )
            ).rows;
          return result;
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
        for (const command of ['CONFIRM', 'CANCEL'] as const) {
          const key = randomUUID(),
            input =
              command === 'CONFIRM'
                ? { expected_version: 1 }
                : {
                    expected_version: 2,
                    reason_code_id: f.cancelReason,
                    note: 'Pembatalan recovery sintetis',
                  };
          await writeFile(
            join(output, 'sales-delivery-recovery-state.json'),
            JSON.stringify({
              run,
              actor: f.cashier,
              context: f.context,
              id: order.id,
              key,
              command,
              input,
            }),
          );
          const before = await snap();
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
                    join(output, `sales-delivery-recovery-${command}-${phase}.json`),
                    'utf8',
                  ),
                ) as Marker;
              } catch {
                /* readiness */
              }
              if (
                !child ||
                child.exitCode !== null ||
                child.signalCode !== null ||
                Date.now() > deadline
              )
                throw Error('Fault point belum tercapai.');
              await new Promise((r) => setTimeout(r, 100));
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
              if (Date.now() > deadline) throw Error('Koneksi worker belum hilang.');
              await new Promise((r) => setTimeout(r, 100));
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
          expect(await snap()).toEqual(before);
          proof.checks.push(command + '_KILL_BEFORE_COMMIT_ALL_94_TABLES_ROLLBACK');
          start('AFTER_COMMIT');
          const post = await marker('AFTER_COMMIT');
          const receiptTable =
            command === 'CONFIRM' ? 'sales_order_confirmations' : 'sales_order_cancellations';
          const witness = (
            await sql<{
              result_json: unknown;
              snapshot_json: unknown;
              snapshot_hash: string;
            }>`SELECT result_json,snapshot_json,snapshot_hash FROM ${sql.table(receiptTable)} WHERE company_id=${f.company} AND sales_order_id=${order.id}`.execute(
              f.db,
            )
          ).rows[0]!;
          expect(manualProposalHash(witness.result_json)).toBe(post.receiptHash);
          expect(manualProposalHash(witness.snapshot_json)).toBe(witness.snapshot_hash);
          await kill(post);
          proof.checks.push(command + '_KILL_AFTER_COMMIT_BEFORE_RESPONSE');
          const committed = await snap(),
            replayWorker = start('REPLAY');
          expect(await new Promise<number | null>((done) => replayWorker.once('exit', done))).toBe(
            0,
          );
          const replay = JSON.parse(
            await readFile(join(output, `sales-delivery-recovery-${command}-REPLAY.json`), 'utf8'),
          ) as { receipt: unknown; receiptHash: string };
          expect(replay.receipt).toEqual(witness.result_json);
          expect(replay.receiptHash).toBe(post.receiptHash);
          expect(await snap()).toEqual(committed);
          proof.checks.push(command + '_NEW_PROCESS_EXACT_REPLAY_NO_EXTRA_EFFECT');
          const event = command === 'CONFIRM' ? 'sales.order.confirmed' : 'sales.order.cancelled',
            scope = command === 'CONFIRM' ? 'sales.order.confirm' : 'sales.order.cancel';
          expect(
            (
              await sql`SELECT (SELECT count(*) FROM ${sql.table(receiptTable)} WHERE sales_order_id=${order.id}) receipts,(SELECT count(*) FROM audit_logs WHERE entity_id=${order.id} AND action=${event}) audits,(SELECT count(*) FROM outbox_events WHERE aggregate_id=${order.id} AND event_type=${event}) events,(SELECT count(*) FROM idempotency_keys WHERE company_id=${f.company} AND scope=${scope} AND key_value=${key}) keys`.execute(
                f.db,
              )
            ).rows[0],
          ).toEqual({ receipts: '1', audits: '1', events: '1', keys: '1' });
          expect(
            (
              await sql`SELECT qty_balance::text,reserved_qty::text,available_qty::text FROM stock_balances WHERE company_id=${f.company} AND sku_id=${f.draftSku.id} AND stock_location_id=${f.location}`.execute(
                f.db,
              )
            ).rows[0],
          ).toMatchObject({
            qty_balance: '10.0000',
            reserved_qty: command === 'CONFIRM' ? '1.0000' : '0.0000',
            available_qty: command === 'CONFIRM' ? '9.0000' : '10.0000',
          });
          proof.checks.push(command + '_ONE_RECEIPT_AUDIT_OUTBOX_KEY_CACHE_RECONCILED');
        }
        const committed = await snap(),
          name = process.env.LOCAL024_CONTAINER!,
          docker = process.env.LOCAL024_DOCKER!;
        if (name !== 'tbpsr-local024-' + run || !docker.endsWith('docker.exe'))
          throw Error('Container restart tidak sesuai ownership.');
        const d = (args: string[]) => {
          const r = spawnSync(docker, ['--context', 'desktop-linux', ...args], {
            encoding: 'utf8',
            windowsHide: true,
            timeout: 30000,
          });
          if (r.status !== 0) throw Error('Operasi container sintetis gagal.');
          return r.stdout.trim();
        };
        const labels = JSON.parse(
          d(['inspect', '--format', '{{json .Config.Labels}}', name]),
        ) as Record<string, string>;
        expect(labels['tbpsr.purpose']).toBe('local024-draft-disposable');
        expect(labels['tbpsr.review-run']).toBe(run);
        await pg.close();
        pg = undefined;
        d(['stop', '--time', '10', name]);
        // Docker tetap aktif; hanya PG milik run ditambahkan lagi, VM tidak dihitung dua kali.
        capacity('sebelum-restart-PG-milik-run', 2);
        d(['start', name]);
        const bindings = JSON.parse(
          d(['inspect', '--format', '{{json .NetworkSettings.Ports}}', name]),
        ) as Record<string, { HostIp: string; HostPort: string }[]>;
        const port = bindings['5432/tcp'];
        if (
          port?.length !== 1 ||
          port[0]!.HostIp !== '127.0.0.1' ||
          !/^\d+$/.test(port[0]!.HostPort)
        )
          throw Error('Binding restart harus tetap loopback tunggal.');
        const address = new URL(process.env.PRICING_TEST_DATABASE_URL!);
        if (
          address.pathname !== '/pricing_test_local024_' + run ||
          address.hostname !== '127.0.0.1'
        )
          throw Error('Target koneksi berbeda.');
        address.port = port[0]!.HostPort;
        process.env.PRICING_TEST_DATABASE_URL = address.href;
        const deadline = Date.now() + 30000;
        for (;;) {
          const r = spawnSync(
            docker,
            [
              '--context',
              'desktop-linux',
              'exec',
              name,
              'pg_isready',
              '-h',
              '127.0.0.1',
              '-U',
              'demo_test',
              '-d',
              'pricing_test_local024_' + run,
            ],
            { encoding: 'utf8', windowsHide: true, timeout: 10000 },
          );
          if (r.status === 0) break;
          if (Date.now() > deadline) throw Error('PG restart belum siap.');
          await new Promise((r) => setTimeout(r, 200));
        }
        pg = await local024Postgres();
        expect(await snap()).toEqual(committed);
        proof.postgresRestart = true;
        proof.checks.push('OWNED_POSTGRES_RESTART_ALL_94_TABLES_UNCHANGED');
        proof.result = 'PASS';
      } finally {
        if (child && child.exitCode === null && child.signalCode === null) {
          const ended = new Promise<void>((done) => child!.once('exit', () => done()));
          child.kill('SIGKILL');
          await ended;
        }
        await pg?.close();
        await writeFile(
          join(output, 'sales-registered-cash-recovery-proof.json'),
          JSON.stringify(proof, null, 2),
        );
        await writeFile(join(output, 'sales-delivery-recovery-worker-output.log'), logs);
      }
    }, 180000);
  },
);
