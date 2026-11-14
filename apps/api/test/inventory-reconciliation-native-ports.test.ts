import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { InventoryReconciliationRuntime } from '../src/modules/inventory-reconciliation/reconciliation.runtime.js';
import { aud01LocalTarget } from '../src/modules/inventory-reconciliation/reconciliation-local-adapters.js';
import {
  Aud01NativePorts,
  type Aud01OwnedNativeChannel,
} from '../src/modules/inventory-reconciliation/reconciliation-native.ports.js';

const run = '20261102000000000_abcdef',
  now = 1793577600000;
const target = aud01LocalTarget(run);
const binding = {
  run,
  profileHash: 'a'.repeat(64),
  session: '6d000000-0000-4000-8000-000000000001',
  workDeadlineMs: now + 5000,
  cleanupDeadlineMs: now + 65000,
};
type Request = {
  run: string;
  profileHash: string;
  session: string;
  sequence: number;
  op: string;
  args: Record<string, unknown>;
};
let runtime: InventoryReconciliationRuntime,
  channel: Aud01OwnedNativeChannel,
  exchange: Mock<(request: Request) => Promise<unknown>>,
  ports: Aud01NativePorts;
beforeEach(() => {
  runtime = new InventoryReconciliationRuntime();
  vi.spyOn(runtime, 'assertEnabled').mockImplementation(() => {});
  exchange = vi.fn(async (raw: Request) => ({
    run: raw.run,
    profileHash: raw.profileHash,
    session: raw.session,
    sequence: raw.sequence,
    ok: true,
    value:
      raw.op === 'root.open'
        ? { id: 1 }
        : raw.op === 'file.open'
          ? { id: 2, nativePath: target.privateRoot + '\\synthetic.csv' }
          : raw.op === 'file.read'
            ? { base64: Buffer.from('csv').toString('base64') }
            : null,
  }));
  channel = { assertOwnership: vi.fn(), exchange: (request) => exchange(request as Request) };
  ports = new Aud01NativePorts(runtime, target, channel, binding, () => now);
});
describe('AUD01 private native channel (mock boundary only)', () => {
  it('default runtime/channel/profile remain deny before exchange', async () => {
    vi.mocked(runtime.assertEnabled).mockRestore();
    expect(ports.configured()).toBe(false);
    await expect(ports.openCheckedRoot(target.privateRoot)).rejects.toBeDefined();
    expect(exchange).not.toHaveBeenCalled();
    expect(new Aud01NativePorts(runtime, target).configured()).toBe(false);
  });
  it('pins target/binding and rejects foreign target before channel IO', async () => {
    const supplied = { ...target };
    const pinned = new Aud01NativePorts(runtime, supplied, channel, binding, () => now);
    supplied.privateRoot = 'D:\\outside';
    expect(pinned.target.privateRoot).toBe(target.privateRoot);
    await expect(pinned.openCheckedRoot('D:\\outside')).rejects.toBeDefined();
    expect(exchange).not.toHaveBeenCalled();
    expect(
      () =>
        new Aud01NativePorts(runtime, target, channel, {
          ...binding,
          run: '20261102000000000_aaaaaa',
        }),
    ).toThrow();
  });
  it('encodes fixed operations and closes held leases after work authority expires', async () => {
    const root = await ports.openCheckedRoot(target.privateRoot),
      file = await root.open('synthetic', 'READ');
    expect(await file.readBounded(10)).toEqual(Buffer.from('csv'));
    vi.mocked(runtime.assertEnabled).mockImplementation(() => {
      throw new Error('work denied');
    });
    await file.close();
    await root.close();
    expect(exchange.mock.calls.map((c) => (c[0] as Request).op)).toEqual([
      'root.open',
      'file.open',
      'file.read',
      'file.close',
      'root.close',
    ]);
    expect(exchange.mock.calls.map((c) => (c[0] as Request).sequence)).toEqual([1, 2, 3, 4, 5]);
  });
  it.each(['run', 'profileHash', 'session', 'sequence'])(
    'rejects response mismatch %s and never retries',
    async (key) => {
      exchange.mockImplementation(async (r: Request) => ({
        run: r.run,
        profileHash: r.profileHash,
        session: r.session,
        sequence: r.sequence,
        [key]: key === 'sequence' ? 9 : 'foreign',
        ok: true,
        value: { id: 1 },
      }));
      await expect(ports.openCheckedRoot(target.privateRoot)).rejects.toBeDefined();
      await expect(ports.openCheckedRoot(target.privateRoot)).rejects.toBeDefined();
      expect(exchange).toHaveBeenCalledTimes(1);
    },
  );
  it('rejects malformed/oversized base64 instead of returning partial bytes', async () => {
    const root = await ports.openCheckedRoot(target.privateRoot),
      file = await root.open('synthetic', 'READ');
    exchange.mockImplementation(async (r: Request) => ({
      run: r.run,
      profileHash: r.profileHash,
      session: r.session,
      sequence: r.sequence,
      ok: true,
      value: { base64: '%%%%' },
    }));
    await expect(file.readBounded(10)).rejects.toBeDefined();
  });
  it('preserves forced unknown in typed cleanup response', async () => {
    exchange.mockImplementation(async (r: Request) => ({
      run: r.run,
      profileHash: r.profileHash,
      session: r.session,
      sequence: r.sequence,
      ok: true,
      value: { forced: null },
    }));
    expect(await ports.stop('a'.repeat(64), 1, 1000)).toEqual({ forced: null });
  });
  it('bounds timeout without relaunch and refuses subsequent work', async () => {
    vi.useFakeTimers();
    try {
      exchange.mockImplementation(() => new Promise(() => {}));
      const attempt = ports.openCheckedRoot(target.privateRoot);
      const rejected = expect(attempt).rejects.toBeDefined();
      await vi.advanceTimersByTimeAsync(5001);
      await rejected;
      await expect(ports.openCheckedRoot(target.privateRoot)).rejects.toBeDefined();
      expect(exchange).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
