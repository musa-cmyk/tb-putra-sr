import 'reflect-metadata';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { sql } from 'kysely';
import type { ActorContext } from '../../src/common/contracts.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { manualProposalHash } from '../../src/modules/pricing/manual-price.contract.js';
import { salesApprovalRecoveryServices } from './sales-order-approval-recovery-services.js';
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
  throw Error('Ownership worker G2 tidak cocok.');
const state = JSON.parse(
  await readFile(join(output, 'sales-order-approval-recovery-state.json'), 'utf8'),
) as {
  run: string;
  actor: ActorContext;
  context: { branch_id: string; warehouse_id: string; counter_id: string };
  id: string;
  key: string;
  requestId: string | null;
  command: 'SUBMIT' | 'RETURN' | 'APPROVE' | 'REVISE' | 'CANCEL';
  input: Record<string, unknown>;
};
if (
  state.run !== run ||
  !['SUBMIT', 'RETURN', 'APPROVE', 'REVISE', 'CANCEL'].includes(state.command)
)
  throw Error('Command recovery G2 tidak sah.');
const event =
  state.command === 'SUBMIT'
    ? 'sales.order.approval_requested'
    : state.command === 'RETURN'
      ? 'sales.order.returned'
      : state.command === 'APPROVE'
        ? 'sales.order.approved'
        : 'sales.order.approval_recovered';
const pause = async (backendPid: number, receiptHash: string | null) => {
  await writeFile(
    join(output, `sales-order-approval-recovery-${state.command}-${phase}.json`),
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
    if (phase === 'BEFORE_COMMIT' && input.eventType === event && input.aggregateId === state.id)
      await pause(
        (await sql<{ pid: number }>`SELECT pg_backend_pid() pid`.execute(trx)).rows[0]!.pid,
        null,
      );
    return id;
  }
}
let services: Awaited<ReturnType<typeof salesApprovalRecoveryServices>> | undefined;
try {
  services = await salesApprovalRecoveryServices(address, run, new RecoveryOutbox());
  const receipt =
    state.command === 'SUBMIT'
      ? await services.confirm.confirm(state.actor, state.key, state.id, state.input, state.context)
      : state.command === 'RETURN' || state.command === 'APPROVE'
        ? await services.actions.record(state.actor, state.requestId!, state.key, {
            action: state.command,
            expectedVersion: 1,
            ...(state.command === 'RETURN' ? { comment: 'Pemulihan proses RETURN sintetis' } : {}),
          })
        : await services.approvals.recover(
            state.actor,
            state.key,
            state.id,
            state.input,
            state.context,
          );
  if (phase === 'AFTER_COMMIT')
    await pause(
      (await sql<{ pid: number }>`SELECT pg_backend_pid() pid`.execute(services.database)).rows[0]!
        .pid,
      manualProposalHash(receipt),
    );
  else if (phase === 'REPLAY') {
    await writeFile(
      join(output, `sales-order-approval-recovery-${state.command}-REPLAY.json`),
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
  } else throw Error('Fault point belum tercapai.');
} catch (e) {
  const error = e as { code?: unknown };
  process.stdout.write(
    JSON.stringify({
      result: 'FAIL',
      phase,
      command: state.command,
      errorCode: typeof error.code === 'string' ? error.code : 'G2_RECOVERY_FAILED',
    }) + '\n',
  );
  process.exitCode = 1;
} finally {
  await services?.close();
}
