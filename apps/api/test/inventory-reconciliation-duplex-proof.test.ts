import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  proofArguments,
  runDuplexProof,
} from '../../../tools/local-review/aud01-duplex-proof-child.mjs';
const now = 1793577600000,
  run = '20261102000000000_abcdef';
const b = {
  run,
  profileHash: 'a'.repeat(64),
  session: '6d000000-0000-4000-8000-000000000001',
  workDeadlineMs: now + 1000,
  cleanupDeadlineMs: now + 7000,
};
describe('AUD01 real-proof payload: in-memory validation only', () => {
  it('requires explicit scoped arguments and rejects missing/expired data', () => {
    expect(proofArguments(['--run', run, '--work-deadline', String(now + 1000)], now)).toEqual({
      run,
      deadline: now + 1000,
    });
    expect(() => proofArguments([], now)).toThrow();
    expect(() => proofArguments(['--run', run, '--work-deadline', String(now)], now)).toThrow();
  });
  it('sends exactly one cleanup-only command and closes its streams normally', async () => {
    const input = new PassThrough(),
      output = new PassThrough(),
      requests: unknown[] = [];
    output.on('data', (chunk) => {
      requests.push(JSON.parse(chunk.toString()));
      input.write(
        JSON.stringify({
          run,
          profileHash: b.profileHash,
          session: b.session,
          sequence: 1,
          ok: true,
          value: { handleErrors: [], containers: [], pending: [] },
        }) + '\n',
      );
    });
    const pending = runDuplexProof(input, output, run, now + 1000, () => now);
    input.write(JSON.stringify({ kind: 'AUD01_SESSION', binding: b }) + '\n');
    expect(await pending).toEqual({ requests: 1 });
    expect(requests).toEqual([
      {
        run,
        profileHash: b.profileHash,
        session: b.session,
        sequence: 1,
        op: 'session.close',
        args: {},
      },
    ]);
    expect(input.destroyed).toBe(true);
  });
  it('rejects foreign bootstrap without granting authority or issuing file/DB operations', async () => {
    const input = new PassThrough(),
      output = new PassThrough();
    let written = 0;
    output.on('data', () => written++);
    const pending = runDuplexProof(input, output, run, now + 1000, () => now),
      rejected = expect(pending).rejects.toBeDefined();
    input.write(
      JSON.stringify({ kind: 'AUD01_SESSION', binding: { ...b, run: 'foreign' } }) + '\n',
    );
    await rejected;
    expect(written).toBe(0);
  });
  it('times out without hanging on a silent peer', async () => {
    vi.useFakeTimers();
    try {
      const input = new PassThrough(),
        output = new PassThrough();
      const p = runDuplexProof(input, output, run, now + 1000, () => now),
        rejected = expect(p).rejects.toBeDefined();
      await vi.advanceTimersByTimeAsync(1001);
      await rejected;
      expect(input.destroyed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
