import 'reflect-metadata';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { sql } from 'kysely';
import type { ActorContext } from '../../src/common/contracts.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { manualProposalHash } from '../../src/modules/pricing/manual-price.contract.js';
import { deliveryRecoveryServices } from './sales-delivery-recovery-services.js';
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
  throw Error('Ownership recovery delivery tidak sah.');
const state = JSON.parse(
  await readFile(join(output, 'sales-delivery-recovery-state.json'), 'utf8'),
) as {
  run: string;
  actor: ActorContext;
  context: { branch_id: string; warehouse_id: string; counter_id: string };
  id: string;
  key: string;
  command: 'CONFIRM' | 'CANCEL';
  input: { expected_version: number; reason_code_id?: string; note?: string };
};
if (
  state.run !== run ||
  !['CONFIRM', 'CANCEL'].includes(state.command) ||
  state.input.expected_version !== (state.command === 'CONFIRM' ? 1 : 2)
)
  throw Error('State recovery berbeda.');
const pause = async (backendPid: number, receiptHash: string | null) => {
  await writeFile(
    join(output, `sales-delivery-recovery-${state.command}-${phase}.json`),
    JSON.stringify({
      run,
      phase,
      command: state.command,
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
    if (
      phase === 'BEFORE_COMMIT' &&
      input.eventType ===
        (state.command === 'CONFIRM' ? 'sales.order.confirmed' : 'sales.order.cancelled')
    )
      await pause(
        (await sql<{ pid: number }>`SELECT pg_backend_pid() pid`.execute(trx)).rows[0]!.pid,
        null,
      );
    return id;
  }
}
let services: Awaited<ReturnType<typeof deliveryRecoveryServices>> | undefined;
try {
  services = await deliveryRecoveryServices(address, run, new RecoveryOutbox());
  const receipt = await (state.command === 'CONFIRM'
    ? services.confirm.confirm(state.actor, state.key, state.id, state.input, state.context)
    : services.cancel.cancel(state.actor, state.key, state.id, state.input, state.context));
  if (phase === 'AFTER_COMMIT')
    await pause(
      (await sql<{ pid: number }>`SELECT pg_backend_pid() pid`.execute(services.database)).rows[0]!
        .pid,
      manualProposalHash(receipt),
    );
  else if (phase === 'REPLAY') {
    await writeFile(
      join(output, `sales-delivery-recovery-${state.command}-REPLAY.json`),
      JSON.stringify({
        result: 'PASS',
        run,
        command: state.command,
        workerPid: process.pid,
        receipt,
        receiptHash: manualProposalHash(receipt),
      }),
    );
    process.stdout.write(JSON.stringify({ result: 'PASS', command: state.command, phase }) + '\n');
  } else throw Error('Fault point tidak tercapai.');
} catch (error) {
  const e = error as { code?: unknown };
  process.stdout.write(
    JSON.stringify({
      result: 'FAIL',
      phase,
      command: state.command,
      errorCode: typeof e.code === 'string' ? e.code : 'RECOVERY_WORKER_FAILED',
    }) + '\n',
  );
  process.exitCode = 1;
} finally {
  await services?.close();
}
