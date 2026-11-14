import 'reflect-metadata';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { sql } from 'kysely';
import { describe, it, expect } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesConfirmManualFixture } from '../helpers/sales-confirm-manual.fixture.js';
import { manualProposalHash } from '../../src/modules/pricing/manual-price.contract.js';

describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL025 recovery proses command nyata', () => {
  it('AC-GEN-009/011 dan AC-CMD-02-04: kill sebelum commit, commit tanpa delivery, replay proses baru', async () => {
    const output = process.env.LOCAL024_OUTPUT!,
      run = process.env.LOCAL024_RUN!,
      root = process.cwd(),
      checks: string[] = [];
    const proof = {
      result: 'FAIL',
      run,
      checks,
      workers: [] as { phase: string; pid: number; killed: boolean }[],
      resources: [] as unknown[],
      tables: 0,
      backupRestore: false,
    };
    let pg: Awaited<ReturnType<typeof local024Postgres>> | undefined,
      child: ChildProcess | undefined,
      logs = '';
    const sha = (v: Uint8Array) => createHash('sha256').update(v).digest('hex');
    try {
      const copy = JSON.parse(
        await readFile(join(root, '.local/sales-confirm-recovery-build-current.json'), 'utf8'),
      ) as { file: string; manifest: string; folder: string };
      if (
        !resolve(copy.file).startsWith(resolve(root, '.local/sales-confirm-recovery-build') + '\\')
      )
        throw Error('Path worker berbeda.');
      const manifest = JSON.parse(await readFile(copy.manifest, 'utf8')) as {
        file: string;
        sha256: string;
        inputs: { path: string; sha256: string }[];
      };
      expect(sha(await readFile(copy.file))).toBe(manifest.sha256);
      for (const f of manifest.inputs)
        expect(sha(await readFile(join(root, f.path)))).toBe(f.sha256);
      pg = await local024Postgres();
      const f = await salesConfirmManualFixture(pg.database),
        x = await f.applied(),
        key = randomUUID();
      await writeFile(
        join(output, 'sales-confirm-recovery-state.json'),
        JSON.stringify({
          run,
          actor: f.cashier,
          context: f.context,
          id: x.order.id,
          key,
          expected_version: 2,
        }),
      );
      const tables = (
        await sql<{
          table_name: string;
        }>`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`.execute(
          f.db,
        )
      ).rows.map((r) => r.table_name);
      proof.tables = tables.length;
      const snapshot = async () => {
        const state: Record<string, unknown[]> = {};
        for (const t of tables)
          state[t] = (
            await sql`SELECT to_jsonb(t) row FROM ${sql.table(t)} t ORDER BY to_jsonb(t)::text`.execute(
              f.db,
            )
          ).rows;
        return state;
      };
      const before = await snapshot();
      const start = (phase: string) => {
        const measured = spawnSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            "$ErrorActionPreference='Stop';$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory;@{available=[long]$m.AvailableBytes;committed=[long]$m.CommittedBytes;limit=[long]$m.CommitLimit}|ConvertTo-Json -Compress",
          ],
          { encoding: 'utf8', windowsHide: true, timeout: 15000 },
        );
        if (measured.status !== 0) throw Error('Guard worker tidak dapat diukur.');
        const m = JSON.parse(measured.stdout) as {
          available: number;
          committed: number;
          limit: number;
        };
        proof.resources.push({ phase, incrementalGiB: 1, reserveGiB: 1, ...m });
        if (m.available < 2 * 1024 ** 3 || m.committed / m.limit >= 0.9)
          throw Error('RAM tambahan worker belum cukup.');
        const clean: Record<string, string> = {};
        for (const [k, v] of Object.entries(process.env))
          if (
            v &&
            /^(path|pathext|systemroot|windir|comspec|temp|tmp|userprofile|localappdata|appdata|programfiles|programdata|LOCAL024_RUN|LOCAL024_OUTPUT|PRICING_TEST_DATABASE_URL|PRICING_TEST_DISPOSABLE)$/i.test(
              k,
            )
          )
            clean[k] = v;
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
          logs += '[stderr worker; detail tidak disimpan]\n';
        });
        if (!child.pid) throw Error('PID worker tidak tersedia.');
        proof.workers.push({ phase, pid: child.pid, killed: false });
        return child;
      };
      type Marker = {
        run: string;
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
              await readFile(join(output, 'sales-confirm-recovery-' + phase + '.json'), 'utf8'),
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
            throw Error('Fault point worker belum tercapai.');
          await new Promise((done) => setTimeout(done, 100));
        }
      };
      const kill = async (mark: Marker) => {
        expect(mark.run).toBe(run);
        expect(mark.orderId).toBe(x.order.id);
        expect(mark.workerPid).toBe(child!.pid);
        const stopped = new Promise<void>((done) => child!.once('exit', () => done()));
        child!.kill('SIGKILL');
        await stopped;
        proof.workers.at(-1)!.killed = true;
        const deadline = Date.now() + 10000;
        while (
          (await sql`SELECT pid FROM pg_stat_activity WHERE pid=${mark.backendPid}`.execute(f.db))
            .rows.length
        ) {
          if (Date.now() > deadline) throw Error('Koneksi worker belum hilang.');
          await new Promise((done) => setTimeout(done, 100));
        }
      };
      start('BEFORE_COMMIT');
      const pre = await marker('BEFORE_COMMIT');
      const tx = (
        await sql<{
          state: string;
          xid: string | null;
        }>`SELECT state,backend_xid::text xid FROM pg_stat_activity WHERE pid=${pre.backendPid}`.execute(
          f.db,
        )
      ).rows[0]!;
      expect(tx.state).toBe('idle in transaction');
      expect(tx.xid).not.toBeNull();
      expect(
        (
          await sql`SELECT id FROM sales_order_confirmations WHERE sales_order_id=${x.order.id}`.execute(
            f.db,
          )
        ).rows,
      ).toHaveLength(0);
      checks.push('REAL_WORKER_HELD_AFTER_HEADER_RECEIPT_AUDIT_OUTBOX_BEFORE_COMMIT');
      await kill(pre);
      expect(await snapshot()).toEqual(before);
      checks.push('KILLED_BEFORE_COMMIT_ALL_TABLES_ROLLED_BACK');
      start('AFTER_COMMIT');
      const post = await marker('AFTER_COMMIT');
      const witness = (
        await sql<{
          result_json: unknown;
          snapshot_json: unknown;
          snapshot_hash: string;
        }>`SELECT result_json,snapshot_json,snapshot_hash FROM sales_order_confirmations WHERE sales_order_id=${x.order.id}`.execute(
          f.db,
        )
      ).rows[0]!;
      expect(manualProposalHash(witness.result_json)).toBe(post.receiptHash);
      expect(manualProposalHash(witness.snapshot_json)).toBe(witness.snapshot_hash);
      await kill(post);
      checks.push('COMMITTED_WORKER_KILLED_BEFORE_DELIVERING_RESPONSE');
      const committed = await snapshot();
      const replayWorker = start('REPLAY');
      const code = await new Promise<number | null>((done) => replayWorker.once('exit', done));
      expect(code).toBe(0);
      const replay = JSON.parse(
        await readFile(join(output, 'sales-confirm-recovery-replay.json'), 'utf8'),
      ) as { result: string; receipt: unknown; receiptHash: string };
      expect(replay.result).toBe('PASS');
      expect(replay.receipt).toEqual(witness.result_json);
      expect(replay.receiptHash).toBe(post.receiptHash);
      expect(await snapshot()).toEqual(committed);
      checks.push('NEW_PROCESS_REPLAY_EXACT_RECEIPT_NO_EXTRA_EFFECT');
      const changedBefore = await snapshot();
      await expect(
        f.confirm.confirm(
          f.cashier,
          key,
          x.order.id,
          { expected_version: 2, note: 'berbeda' },
          f.context,
        ),
      ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
      expect(await snapshot()).toEqual(changedBefore);
      const counts = (
        await sql<{
          receipts: string;
          audits: string;
          events: string;
          keys: string;
        }>`SELECT (SELECT count(*) FROM sales_order_confirmations WHERE sales_order_id=${x.order.id}) receipts,(SELECT count(*) FROM audit_logs WHERE entity_id=${x.order.id} AND action='sales.order.confirmed') audits,(SELECT count(*) FROM outbox_events WHERE aggregate_id=${x.order.id} AND event_type='sales.order.confirmed') events,(SELECT count(*) FROM idempotency_keys WHERE company_id=${f.company} AND scope='sales.order.confirm' AND key_value=${key}) keys`.execute(
          f.db,
        )
      ).rows[0]!;
      expect(counts).toEqual({ receipts: '1', audits: '1', events: '1', keys: '1' });
      checks.push('CHANGED_KEY_PAYLOAD_REJECTED_RECEIPT_AUDIT_OUTBOX_ONE');
      proof.result = 'PASS';
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) {
        const ended = new Promise<void>((done) => child!.once('exit', () => done()));
        child.kill('SIGKILL');
        await ended;
      }
      await pg?.close();
      await writeFile(
        join(output, 'sales-confirm-recovery-proof.json'),
        JSON.stringify(proof, null, 2),
      );
      await writeFile(join(output, 'sales-confirm-recovery-worker-output.log'), logs);
    }
  }, 150000);
});
