// Transport-only native-proof payload (explicit ESM). No DB/Auth/files/network or services.
// A response/return value is not native ownership, exit or integration proof.
import type { Readable, Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

type Binding = {
  run: string;
  profileHash: string;
  session: string;
  workDeadlineMs: number;
  cleanupDeadlineMs: number;
};
const bad = () => new Error('AUD01_DUPLEX_PROOF_REJECTED');
export function proofArguments(args: string[], now: number) {
  const { values } = parseArgs({
    args,
    options: { run: { type: 'string' }, 'work-deadline': { type: 'string' } },
  });
  const deadline = Number(values['work-deadline']);
  if (
    !/^\d{17}_[a-f0-9]{6}$/.test(values.run ?? '') ||
    !Number.isSafeInteger(deadline) ||
    deadline <= now
  )
    throw bad();
  return { run: values.run!, deadline };
}
export function runDuplexProof(
  input: Readable,
  output: Writable,
  run: string,
  deadline: number,
  clock: () => number = Date.now,
) {
  if (!/^\d{17}_[a-f0-9]{6}$/.test(run) || !Number.isSafeInteger(deadline) || deadline <= clock())
    throw bad();
  return new Promise<{ requests: 1 }>((resolve, reject) => {
    let bytes = Buffer.alloc(0),
      binding: Binding | undefined,
      finished = false;
    const cleanup = () => {
      clearTimeout(timer);
      input.off('data', data);
      input.off('end', fail);
    };
    const fail = () => {
      if (finished) return;
      finished = true;
      cleanup();
      input.destroy();
      output.destroy();
      reject(bad());
    };
    const data = (chunk: unknown) => {
      try {
        if (finished || !Buffer.isBuffer(chunk) || clock() >= deadline) throw bad();
        bytes = Buffer.concat([bytes, chunk]);
        if (bytes.byteLength > 2048) throw bad();
        const at = bytes.indexOf(10);
        if (at < 0) return;
        if (at !== bytes.length - 1) throw bad();
        const value = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, -1)),
        ) as Record<string, unknown>;
        bytes = Buffer.alloc(0);
        if (!binding) {
          const b = value.binding as Binding | undefined;
          if (
            value.kind !== 'AUD01_SESSION' ||
            !b ||
            b.run !== run ||
            !/^[a-f0-9]{64}$/.test(b.profileHash) ||
            !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(b.session) ||
            b.workDeadlineMs !== deadline ||
            !Number.isSafeInteger(b.cleanupDeadlineMs) ||
            b.cleanupDeadlineMs <= deadline ||
            b.cleanupDeadlineMs - deadline > 120000
          )
            throw bad();
          binding = { ...b };
          output.write(
            JSON.stringify({
              run,
              profileHash: b.profileHash,
              session: b.session,
              sequence: 1,
              op: 'session.close',
              args: {},
            }) + '\n',
            (error) => {
              if (error) fail();
            },
          );
        } else {
          const result = value.value as
            { handleErrors?: unknown; containers?: unknown; pending?: unknown } | undefined;
          if (
            value.run !== run ||
            value.profileHash !== binding.profileHash ||
            value.session !== binding.session ||
            value.sequence !== 1 ||
            value.ok !== true ||
            !result ||
            !Array.isArray(result.handleErrors) ||
            result.handleErrors.length ||
            !Array.isArray(result.containers) ||
            result.containers.length ||
            !Array.isArray(result.pending) ||
            result.pending.length
          )
            throw bad();
          input.off('data', data);
          input.off('end', fail);
          input.destroy();
          output.end(() => {
            if (!finished) {
              finished = true;
              cleanup();
              resolve({ requests: 1 });
            }
          });
        }
      } catch {
        fail();
      }
    };
    const timer = setTimeout(fail, Math.min(5000, deadline - clock()));
    timer.unref();
    input.on('data', data);
    input.on('end', fail);
    input.on('error', fail);
    output.on('error', fail);
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { run, deadline } = proofArguments(process.argv.slice(2), Date.now());
    await runDuplexProof(process.stdin, process.stdout, run, deadline);
    process.exitCode = 0;
  } catch {
    // No payload/environment/exception echo. Parent verifies actual exit/job.
    process.exitCode = 1;
    process.stdin.destroy();
    process.stdout.end();
  }
}
