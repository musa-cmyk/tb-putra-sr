import { PassThrough, Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  Aud01InheritedChannel,
  bootstrapAud01InheritedPorts,
} from '../src/modules/inventory-reconciliation/reconciliation-native.channel.js';
import { InventoryReconciliationRuntime } from '../src/modules/inventory-reconciliation/reconciliation.runtime.js';
import { aud01LocalTarget } from '../src/modules/inventory-reconciliation/reconciliation-local-adapters.js';

const now = 1793577600000,
  target = aud01LocalTarget('20261102000000000_abcdef');
const binding = {
  run: target.run,
  profileHash: 'a'.repeat(64),
  session: '6d000000-0000-4000-8000-000000000001',
  workDeadlineMs: now + 10000,
  cleanupDeadlineMs: now + 70000,
};
const request = (sequence = 1) => ({
  run: binding.run,
  profileHash: binding.profileHash,
  session: binding.session,
  sequence,
  op: 'root.open',
  args: { root: target.privateRoot },
});
const response = (sequence = 1) => ({
  run: binding.run,
  profileHash: binding.profileHash,
  session: binding.session,
  sequence,
  ok: true,
  value: { id: 1 },
});
const setup = () => {
  const input = new PassThrough(),
    output = new PassThrough(),
    owner = vi.fn();
  return {
    input,
    output,
    owner,
    channel: new Aud01InheritedChannel(input, output, owner, binding),
  };
};
describe('AUD01 inherited channel: in-memory streams, no native IO', () => {
  it('binds split bootstrap then serves an API request on the same private streams', async () => {
    const input = new PassThrough(),
      output = new PassThrough(),
      owner = vi.fn();
    const runtime = new InventoryReconciliationRuntime();
    vi.spyOn(runtime, 'assertEnabled').mockImplementation(() => {});
    const pending = bootstrapAud01InheritedPorts(
      runtime,
      target,
      input,
      output,
      owner,
      binding,
      1000,
      () => now,
    );
    const boot = Buffer.from(JSON.stringify({ kind: 'AUD01_SESSION', binding }) + '\n');
    input.write(boot.subarray(0, 17));
    input.write(boot.subarray(17));
    const { ports, channel } = await pending;
    output.on('data', () => input.write(JSON.stringify(response()) + '\n'));
    const root = await ports.openCheckedRoot(target.privateRoot);
    expect(root).toHaveProperty('open');
    expect(ports.configured()).toBe(true);
    channel.dispose();
    expect(ports.configured()).toBe(false);
  });
  it('default runtime blocks before listeners or writes', async () => {
    const input = new PassThrough(),
      output = new PassThrough(),
      owner = vi.fn();
    await expect(
      bootstrapAud01InheritedPorts(
        new InventoryReconciliationRuntime(),
        target,
        input,
        output,
        owner,
        binding,
        1000,
        () => now,
      ),
    ).rejects.toBeDefined();
    expect(input.listenerCount('data')).toBe(0);
    expect(owner).not.toHaveBeenCalled();
  });
  it('handles fragmented UTF8 and sequential frames without losing request identity', async () => {
    const f = setup();
    for (const n of [1, 2]) {
      const pending = f.channel.exchange(request(n), 1000);
      const bytes = Buffer.from(JSON.stringify({ ...response(n), value: 'é' }) + '\n');
      f.input.write(bytes.subarray(0, bytes.length - 4));
      f.input.write(bytes.subarray(bytes.length - 4));
      expect(await pending).toMatchObject({ sequence: n, value: 'é' });
    }
    f.channel.dispose();
    expect(f.input.listenerCount('data')).toBe(0);
  });
  it.each(['foreign', 'multiple', 'invalidUTF8', 'oversized'])(
    'poisons the owned channel on %s response without retry',
    async (kind) => {
      const f = setup(),
        pending = f.channel.exchange(request(), 1000);
      const rejected = expect(pending).rejects.toBeDefined();
      const bytes =
        kind === 'foreign'
          ? Buffer.from(JSON.stringify({ ...response(), session: 'foreign' }) + '\n')
          : kind === 'multiple'
            ? Buffer.from(JSON.stringify(response()) + '\n{}\n')
            : kind === 'invalidUTF8'
              ? Buffer.from([255, 10])
              : Buffer.alloc(1500002, 120);
      f.input.write(bytes);
      await rejected;
      await expect(f.channel.exchange(request(), 1000)).rejects.toBeDefined();
      expect(f.input.destroyed).toBe(true);
      expect(f.output.destroyed).toBe(true);
    },
  );
  it('times out once and does not accept a late response or relaunch', async () => {
    vi.useFakeTimers();
    try {
      const f = setup(),
        pending = f.channel.exchange(request(), 100);
      const rejected = expect(pending).rejects.toBeDefined();
      await vi.advanceTimersByTimeAsync(101);
      await rejected;
      expect(() => f.channel.assertOwnership()).toThrow();
      expect(f.input.listenerCount('data')).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it('rejects concurrent exchange while preserving the original pending request', async () => {
    const f = setup(),
      first = f.channel.exchange(request(), 1000);
    await expect(f.channel.exchange(request(2), 1000)).rejects.toBeDefined();
    f.input.write(JSON.stringify(response()) + '\n');
    await expect(first).resolves.toMatchObject({ sequence: 1 });
    f.channel.dispose();
  });
  it('fails closed on lost ownership and write failure', async () => {
    const f = setup();
    f.owner.mockImplementation(() => {
      throw new Error('synthetic denied');
    });
    await expect(f.channel.exchange(request(), 1000)).rejects.toBeDefined();
    f.channel.dispose();
    const input = new PassThrough(),
      output = new Writable({
        write(_bytes, _encoding, callback) {
          callback(new Error('synthetic write'));
        },
      });
    const channel = new Aud01InheritedChannel(input, output, () => {}, binding);
    await expect(channel.exchange(request(), 1000)).rejects.toBeDefined();
    expect(input.destroyed).toBe(true);
  });
  it('rejects foreign bootstrap metadata without treating it as authority', async () => {
    const input = new PassThrough(),
      output = new PassThrough(),
      runtime = new InventoryReconciliationRuntime();
    vi.spyOn(runtime, 'assertEnabled').mockImplementation(() => {});
    const pending = bootstrapAud01InheritedPorts(
      runtime,
      target,
      input,
      output,
      () => {},
      binding,
      1000,
      () => now,
    );
    const rejected = expect(pending).rejects.toBeDefined();
    input.write(
      JSON.stringify({
        kind: 'AUD01_SESSION',
        binding: { ...binding, profileHash: 'b'.repeat(64) },
      }) + '\n',
    );
    await rejected;
    expect(input.destroyed).toBe(true);
  });
});
