import 'reflect-metadata';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { sql } from 'kysely';
import type { ActorContext } from '../../src/common/contracts.js';
import { manualProposalHash } from '../../src/modules/pricing/manual-price.contract.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { confirmRecoveryServices } from './sales-confirm-recovery-services.js';

const phase = process.argv[2],
  run = process.env.LOCAL024_RUN!,
  output = process.env.LOCAL024_OUTPUT!,
  address = process.env.PRICING_TEST_DATABASE_URL!;
if (
  !['BEFORE_COMMIT', 'AFTER_COMMIT', 'REPLAY'].includes(phase ?? '') ||
  process.argv.length !== 3 ||
  !/^\d{17}_[a-f0-9]{6}$/.test(run) ||
  resolve(output) !== resolve(process.cwd(), '.local/local024-native', run)
)
  throw Error('Ownership recovery worker tidak sah.');
const state = JSON.parse(
  await readFile(join(output, 'sales-confirm-recovery-state.json'), 'utf8'),
) as {
  run: string;
  actor: ActorContext;
  context: { branch_id: string; warehouse_id: string; counter_id: string };
  id: string;
  key: string;
  expected_version: number;
};
if (state.run !== run || state.expected_version !== 2) throw Error('State recovery berbeda.');
const pause = async (backendPid: number, receiptHash: string | null) => {
  await writeFile(
    join(output, 'sales-confirm-recovery-' + phase + '.json'),
    JSON.stringify({
      run,
      phase,
      workerPid: process.pid,
      backendPid,
      orderId: state.id,
      receiptHash,
    }),
  );
  await new Promise<void>(() => {
    setInterval(() => undefined, 1000);
  });
};
class RecoveryOutbox extends OutboxService {
  override async append(
    trx: Parameters<OutboxService['append']>[0],
    input: Parameters<OutboxService['append']>[1],
  ) {
    const id = await super.append(trx, input);
    if (phase === 'BEFORE_COMMIT' && input.eventType === 'sales.order.confirmed') {
      const pid = (await sql<{ pid: number }>`SELECT pg_backend_pid() pid`.execute(trx)).rows[0]!
        .pid;
      await pause(pid, null);
    }
    return id;
  }
}
let services: Awaited<ReturnType<typeof confirmRecoveryServices>> | undefined;
try {
  services = await confirmRecoveryServices(address, run, new RecoveryOutbox());
  const receipt = await services.confirm.confirm(
    state.actor,
    state.key,
    state.id,
    { expected_version: state.expected_version },
    state.context,
  );
  if (phase === 'AFTER_COMMIT') {
    const pid = (await sql<{ pid: number }>`SELECT pg_backend_pid() pid`.execute(services.database))
      .rows[0]!.pid;
    await pause(pid, manualProposalHash(receipt));
  } else if (phase === 'REPLAY') {
    await writeFile(
      join(output, 'sales-confirm-recovery-replay.json'),
      JSON.stringify({
        result: 'PASS',
        run,
        phase,
        workerPid: process.pid,
        receipt,
        receiptHash: manualProposalHash(receipt),
      }),
    );
    process.stdout.write(JSON.stringify({ result: 'PASS', phase }) + '\n');
  } else throw Error('Worker pra-commit tidak berhenti pada fault point.');
} catch (error) {
  const e = error as { code?: unknown };
  process.stdout.write(
    JSON.stringify({
      result: 'FAIL',
      phase,
      errorCode: typeof e.code === 'string' ? e.code : 'RECOVERY_WORKER_FAILED',
    }) + '\n',
  );
  process.exitCode = 1;
} finally {
  await services?.close();
}
