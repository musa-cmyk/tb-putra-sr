import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { startWorkerProcess } from '../src/main.js';
import {
  createWorkerLifecycle,
  installWorkerSignalHandlers,
  type IntervalScheduler,
  type WorkerLifecycleOptions,
  type WorkerSignal,
  type WorkerSignalSource,
} from '../src/worker-lifecycle.js';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => undefined;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

class ManualScheduler implements IntervalScheduler {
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

class TestSignals implements WorkerSignalSource {
  private readonly emitter = new EventEmitter();

  on(signal: WorkerSignal, listener: () => void): void {
    this.emitter.on(signal, listener);
  }

  off(signal: WorkerSignal, listener: () => void): void {
    this.emitter.off(signal, listener);
  }

  emit(signal: WorkerSignal): void {
    this.emitter.emit(signal);
  }
}

function createOptions(overrides: Partial<WorkerLifecycleOptions> = {}): WorkerLifecycleOptions & {
  database: { destroy: ReturnType<typeof vi.fn> };
  logger: { info: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
  scheduler: ManualScheduler;
} {
  return {
    database: { destroy: vi.fn(() => Promise.resolve()) },
    intervalMs: 60_000,
    logger: { info: vi.fn(), error: vi.fn() },
    runMaintenance: vi.fn(() => Promise.resolve({ completed: 1 })),
    scheduler: new ManualScheduler(),
    ...overrides,
  } as WorkerLifecycleOptions & {
    database: { destroy: ReturnType<typeof vi.fn> };
    logger: { info: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
    scheduler: ManualScheduler;
  };
}

describe('STG-3A worker process lifecycle', () => {
  it('keeps an intentionally referenced maintenance schedule active', async () => {
    const options = createOptions();
    const lifecycle = createWorkerLifecycle(options);

    await lifecycle.start();

    expect(options.scheduler.setInterval.mock.calls).toEqual([[expect.any(Function), 60_000]]);
    expect(options.scheduler.clearInterval.mock.calls).toHaveLength(0);
    await lifecycle.shutdown();
  });

  it('does not overlap maintenance iterations', async () => {
    const running = deferred();
    const runMaintenance = vi
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce({ initial: 1 })
      .mockImplementationOnce(() => running.promise);
    const options = createOptions({ runMaintenance });
    const lifecycle = createWorkerLifecycle(options);
    await lifecycle.start();

    options.scheduler.tick();
    options.scheduler.tick();
    expect(runMaintenance).toHaveBeenCalledTimes(2);

    running.resolve();
    await lifecycle.shutdown();
  });

  it.each(['SIGTERM', 'SIGINT'] as const)(
    '%s stops scheduling and shuts down gracefully',
    async (signal) => {
      const runMaintenance = vi.fn(() => Promise.resolve({ completed: 1 }));
      const options = createOptions({ runMaintenance });
      const lifecycle = createWorkerLifecycle(options);
      const signals = new TestSignals();
      installWorkerSignalHandlers(lifecycle, signals, vi.fn());
      await lifecycle.start();

      signals.emit(signal);
      await lifecycle.shutdown();
      options.scheduler.tick();

      expect(options.scheduler.clearInterval.mock.calls).toEqual([[options.scheduler.handle]]);
      expect(options.database.destroy.mock.calls).toHaveLength(1);
      expect(runMaintenance).toHaveBeenCalledTimes(1);
    },
  );

  it('waits for an in-flight run before destroying the database', async () => {
    const running = deferred();
    const runMaintenance = vi
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce({ initial: 1 })
      .mockImplementationOnce(() => running.promise);
    const options = createOptions({ runMaintenance });
    const lifecycle = createWorkerLifecycle(options);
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
    const lifecycle = createWorkerLifecycle(options);
    await lifecycle.start();

    await Promise.all([lifecycle.shutdown(), lifecycle.shutdown(), lifecycle.shutdown()]);

    expect(options.scheduler.clearInterval.mock.calls).toHaveLength(1);
    expect(options.database.destroy.mock.calls).toHaveLength(1);
  });

  it('logs a failed iteration and allows the next iteration to run', async () => {
    const failure = new Error('temporary maintenance failure');
    const runMaintenance = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({ recovered: 1 });
    const options = createOptions({ runMaintenance });
    const lifecycle = createWorkerLifecycle(options);

    await lifecycle.start();
    options.scheduler.tick();
    await vi.waitFor(() => expect(runMaintenance).toHaveBeenCalledTimes(2));

    expect(options.logger.error.mock.calls).toContainEqual([
      { err: failure },
      'maintenance failed',
    ]);
    expect(options.logger.info.mock.calls).toContainEqual([
      { recovered: 1 },
      'maintenance completed',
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

    await expect(startWorkerProcess(() => options, new TestSignals())).rejects.toBe(failure);
    expect(options.database.destroy.mock.calls).toHaveLength(1);
  });

  it('closes a partially started health server when worker startup fails', async () => {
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

    await expect(startWorkerProcess(() => options, new TestSignals())).rejects.toBe(failure);
    expect(healthServer.beginShutdown).toHaveBeenCalledTimes(1);
    expect(healthServer.close).toHaveBeenCalledTimes(1);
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
    const lifecycle = createWorkerLifecycle(options);
    await lifecycle.start();

    await expect(lifecycle.shutdown()).rejects.toBe(closeFailure);
    await expect(lifecycle.shutdown()).rejects.toBe(closeFailure);
    expect(options.database.destroy.mock.calls).toHaveLength(1);
  });
});
