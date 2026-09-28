import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  createDispatcherLifecycle,
  installDispatcherSignalHandlers,
  type DispatcherLifecycleOptions,
  type DispatcherSignal,
  type DispatcherSignalSource,
  type PollScheduler,
} from '../src/dispatcher-lifecycle.js';
import { startOutboxDispatcherProcess } from '../src/main.js';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => undefined;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

class ManualScheduler implements PollScheduler {
  callback: (() => void) | undefined;
  readonly handle = {};
  readonly setInterval = vi.fn((callback: () => void) => {
    this.callback = callback;
    return this.handle;
  });
  readonly clearInterval = vi.fn();

  tick(): void {
    this.callback?.();
  }
}

class TestSignals implements DispatcherSignalSource {
  private readonly emitter = new EventEmitter();

  on(signal: DispatcherSignal, listener: () => void): void {
    this.emitter.on(signal, listener);
  }

  off(signal: DispatcherSignal, listener: () => void): void {
    this.emitter.off(signal, listener);
  }

  emit(signal: DispatcherSignal): void {
    this.emitter.emit(signal);
  }
}

function createOptions(
  overrides: Partial<DispatcherLifecycleOptions> = {},
): DispatcherLifecycleOptions & {
  database: { destroy: ReturnType<typeof vi.fn> };
  logger: { info: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
  scheduler: ManualScheduler;
} {
  return {
    database: { destroy: vi.fn(() => Promise.resolve()) },
    intervalMs: 1_000,
    logger: { info: vi.fn(), error: vi.fn() },
    dispatch: vi.fn(() => Promise.resolve({ published: 0, failed: 0 })),
    scheduler: new ManualScheduler(),
    ...overrides,
  } as DispatcherLifecycleOptions & {
    database: { destroy: ReturnType<typeof vi.fn> };
    logger: { info: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
    scheduler: ManualScheduler;
  };
}

describe('STG-3B outbox dispatcher process lifecycle', () => {
  it('keeps an intentionally referenced polling schedule active after the immediate cycle', async () => {
    const options = createOptions();
    const lifecycle = createDispatcherLifecycle(options);

    await lifecycle.start();

    expect(options.scheduler.setInterval.mock.calls).toEqual([[expect.any(Function), 1_000]]);
    expect(options.scheduler.clearInterval.mock.calls).toHaveLength(0);
    await lifecycle.shutdown();
  });

  it('does not overlap dispatch cycles', async () => {
    const running = deferred();
    const dispatch = vi
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce({ published: 0, failed: 0 })
      .mockImplementationOnce(() => running.promise);
    const options = createOptions({ dispatch });
    const lifecycle = createDispatcherLifecycle(options);
    await lifecycle.start();

    options.scheduler.tick();
    options.scheduler.tick();
    expect(dispatch).toHaveBeenCalledTimes(2);

    running.resolve();
    await lifecycle.shutdown();
  });

  it.each(['SIGTERM', 'SIGINT'] as const)(
    '%s stops polling and shuts down gracefully',
    async (signal) => {
      const dispatch = vi.fn(() => Promise.resolve({ published: 0, failed: 0 }));
      const options = createOptions({ dispatch });
      const lifecycle = createDispatcherLifecycle(options);
      const signals = new TestSignals();
      installDispatcherSignalHandlers(lifecycle, signals, vi.fn());
      await lifecycle.start();

      signals.emit(signal);
      await lifecycle.shutdown();
      options.scheduler.tick();

      expect(options.scheduler.clearInterval.mock.calls).toEqual([[options.scheduler.handle]]);
      expect(options.database.destroy.mock.calls).toHaveLength(1);
      expect(dispatch).toHaveBeenCalledTimes(1);
    },
  );

  it('waits for an in-flight cycle before destroying the database', async () => {
    const running = deferred();
    const dispatch = vi
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce({ published: 0, failed: 0 })
      .mockImplementationOnce(() => running.promise);
    const options = createOptions({ dispatch });
    const lifecycle = createDispatcherLifecycle(options);
    await lifecycle.start();
    options.scheduler.tick();

    const shutdown = lifecycle.shutdown();
    await Promise.resolve();
    expect(options.database.destroy.mock.calls).toHaveLength(0);

    running.resolve();
    await shutdown;
    expect(options.database.destroy.mock.calls).toHaveLength(1);
  });

  it('makes repeated shutdown calls share one cleanup', async () => {
    const options = createOptions();
    const lifecycle = createDispatcherLifecycle(options);
    await lifecycle.start();

    await Promise.all([lifecycle.shutdown(), lifecycle.shutdown(), lifecycle.shutdown()]);

    expect(options.scheduler.clearInterval.mock.calls).toHaveLength(1);
    expect(options.database.destroy.mock.calls).toHaveLength(1);
  });

  it('logs a failed cycle and allows the next cycle to run', async () => {
    const failure = new Error('temporary dispatch failure');
    const dispatch = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({ published: 1, failed: 0 });
    const options = createOptions({ dispatch });
    const lifecycle = createDispatcherLifecycle(options);

    await lifecycle.start();
    options.scheduler.tick();
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));

    expect(options.logger.error.mock.calls).toContainEqual([
      { err: failure },
      'outbox dispatch failed',
    ]);
    expect(options.logger.info.mock.calls).toContainEqual([
      { published: 1, failed: 0 },
      'outbox dispatch completed',
    ]);
    await lifecycle.shutdown();
  });

  it('surfaces startup failure after cleaning up the database', async () => {
    const failure = new Error('scheduler startup failure');
    const options = createOptions({
      scheduler: {
        setInterval: () => {
          throw failure;
        },
        clearInterval: vi.fn(),
      },
    });

    await expect(startOutboxDispatcherProcess(() => options, new TestSignals())).rejects.toBe(
      failure,
    );
    expect(options.database.destroy.mock.calls).toHaveLength(1);
  });

  it('closes a partially started health server when dispatcher startup fails', async () => {
    const failure = new Error('scheduler startup failure after health bind');
    const healthServer = {
      start: vi.fn(() => Promise.resolve()),
      markStarted: vi.fn(),
      beginShutdown: vi.fn(),
      close: vi.fn(() => Promise.resolve()),
    };
    const options = createOptions({
      healthServer,
      scheduler: {
        setInterval: () => {
          throw failure;
        },
        clearInterval: vi.fn(),
      },
    });

    await expect(startOutboxDispatcherProcess(() => options, new TestSignals())).rejects.toBe(
      failure,
    );
    expect(healthServer.beginShutdown.mock.calls).toHaveLength(1);
    expect(healthServer.close.mock.calls).toHaveLength(1);
    expect(options.database.destroy.mock.calls).toHaveLength(1);
  });

  it('still destroys the database exactly once when health-server close fails', async () => {
    const closeFailure = new Error('health close failure');
    const healthServer = {
      start: vi.fn(() => Promise.resolve()),
      markStarted: vi.fn(),
      beginShutdown: vi.fn(),
      close: vi.fn(() => Promise.reject(closeFailure)),
    };
    const options = createOptions({ healthServer });
    const lifecycle = createDispatcherLifecycle(options);
    await lifecycle.start();

    await expect(lifecycle.shutdown()).rejects.toBe(closeFailure);
    await expect(lifecycle.shutdown()).rejects.toBe(closeFailure);
    expect(options.database.destroy.mock.calls).toHaveLength(1);
  });
});
