export type DispatcherSignal = 'SIGINT' | 'SIGTERM';

export interface DispatcherDatabase {
  destroy(): Promise<void>;
}

export interface DispatcherLogger {
  info(details: unknown, message: string): void;
  error(details: { err: unknown }, message: string): void;
}

export interface PollScheduler {
  setInterval(callback: () => void, intervalMs: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface DispatcherSignalSource {
  on(signal: DispatcherSignal, listener: () => void): void;
  off(signal: DispatcherSignal, listener: () => void): void;
}

export interface DispatcherLifecycle {
  start(): Promise<void>;
  shutdown(): Promise<void>;
}

export interface DispatcherHealthLifecycle {
  start(): Promise<void>;
  markStarted(): void;
  beginShutdown(): void;
  close(): Promise<void>;
}

export interface DispatcherLifecycleOptions {
  database: DispatcherDatabase;
  intervalMs: number;
  logger: DispatcherLogger;
  dispatch: () => Promise<unknown>;
  healthServer?: DispatcherHealthLifecycle;
  scheduler?: PollScheduler;
}

const defaultScheduler: PollScheduler = {
  setInterval: (callback, intervalMs) => setInterval(callback, intervalMs),
  clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout),
};

export function createDispatcherLifecycle(
  options: DispatcherLifecycleOptions,
): DispatcherLifecycle {
  const scheduler = options.scheduler ?? defaultScheduler;
  let intervalHandle: unknown;
  let activeCycle: Promise<void> | undefined;
  let startPromise: Promise<void> | undefined;
  let shutdownPromise: Promise<void> | undefined;
  let shuttingDown = false;

  const runCycle = async (): Promise<void> => {
    if (shuttingDown || activeCycle) return;

    const execution = (async () => {
      try {
        const result = await options.dispatch();
        options.logger.info(result, 'outbox dispatch completed');
      } catch (error) {
        options.logger.error({ err: error }, 'outbox dispatch failed');
      }
    })();
    activeCycle = execution;
    try {
      await execution;
    } finally {
      if (activeCycle === execution) activeCycle = undefined;
    }
  };

  const start = (): Promise<void> => {
    startPromise ??= (async () => {
      if (!Number.isFinite(options.intervalMs) || options.intervalMs <= 0) {
        throw new Error('OUTBOX_POLL_INTERVAL_MS must be a positive finite number');
      }
      await options.healthServer?.start();
      await runCycle();
      if (shuttingDown) return;
      intervalHandle = scheduler.setInterval(() => {
        void runCycle();
      }, options.intervalMs);
      options.healthServer?.markStarted();
    })();
    return startPromise;
  };

  const shutdown = (): Promise<void> => {
    shutdownPromise ??= (async () => {
      shuttingDown = true;
      options.healthServer?.beginShutdown();
      if (intervalHandle !== undefined) {
        scheduler.clearInterval(intervalHandle);
        intervalHandle = undefined;
      }
      const closeHealth = options.healthServer?.close();
      try {
        if (activeCycle) await activeCycle;
        if (closeHealth) await closeHealth;
      } finally {
        await options.database.destroy();
      }
    })();
    return shutdownPromise;
  };

  return { start, shutdown };
}

export function installDispatcherSignalHandlers(
  lifecycle: DispatcherLifecycle,
  signalSource: DispatcherSignalSource,
  onShutdownError: (error: unknown) => void,
): () => void {
  let installed = true;
  const dispose = () => {
    if (!installed) return;
    installed = false;
    signalSource.off('SIGTERM', onSigterm);
    signalSource.off('SIGINT', onSigint);
  };
  const shutdown = () => {
    void lifecycle.shutdown().then(dispose, (error: unknown) => {
      dispose();
      onShutdownError(error);
    });
  };
  const onSigterm = () => shutdown();
  const onSigint = () => shutdown();
  signalSource.on('SIGTERM', onSigterm);
  signalSource.on('SIGINT', onSigint);
  return dispose;
}
