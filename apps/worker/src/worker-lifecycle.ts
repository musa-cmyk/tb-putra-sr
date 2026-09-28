export type WorkerSignal = 'SIGINT' | 'SIGTERM';

export interface WorkerDatabase {
  destroy(): Promise<void>;
}

export interface WorkerLogger {
  info(details: unknown, message: string): void;
  error(details: { err: unknown }, message: string): void;
}

export interface IntervalScheduler {
  setInterval(callback: () => void, intervalMs: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface WorkerSignalSource {
  on(signal: WorkerSignal, listener: () => void): void;
  off(signal: WorkerSignal, listener: () => void): void;
}

export interface WorkerLifecycle {
  start(): Promise<void>;
  shutdown(): Promise<void>;
}

export interface WorkerHealthLifecycle {
  start(): Promise<void>;
  markStarted(): void;
  beginShutdown(): void;
  close(): Promise<void>;
}

export interface WorkerLifecycleOptions {
  database: WorkerDatabase;
  intervalMs: number;
  logger: WorkerLogger;
  runMaintenance: () => Promise<unknown>;
  healthServer?: WorkerHealthLifecycle;
  scheduler?: IntervalScheduler;
}

const defaultScheduler: IntervalScheduler = {
  setInterval: (callback, intervalMs) => setInterval(callback, intervalMs),
  clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout),
};

export function createWorkerLifecycle(options: WorkerLifecycleOptions): WorkerLifecycle {
  const scheduler = options.scheduler ?? defaultScheduler;
  let intervalHandle: unknown;
  let activeRun: Promise<void> | undefined;
  let startPromise: Promise<void> | undefined;
  let shutdownPromise: Promise<void> | undefined;
  let shuttingDown = false;

  const runIteration = async (): Promise<void> => {
    if (shuttingDown || activeRun) return;

    const execution = (async () => {
      try {
        const result = await options.runMaintenance();
        options.logger.info(result, 'maintenance completed');
      } catch (error) {
        options.logger.error({ err: error }, 'maintenance failed');
      }
    })();
    activeRun = execution;
    try {
      await execution;
    } finally {
      if (activeRun === execution) activeRun = undefined;
    }
  };

  const start = (): Promise<void> => {
    startPromise ??= (async () => {
      if (!Number.isFinite(options.intervalMs) || options.intervalMs <= 0) {
        throw new Error('MAINTENANCE_INTERVAL_MS must be a positive finite number');
      }
      await options.healthServer?.start();
      await runIteration();
      if (shuttingDown) return;
      intervalHandle = scheduler.setInterval(() => {
        void runIteration();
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
        if (activeRun) await activeRun;
        if (closeHealth) await closeHealth;
      } finally {
        await options.database.destroy();
      }
    })();
    return shutdownPromise;
  };

  return { start, shutdown };
}

export function installWorkerSignalHandlers(
  lifecycle: WorkerLifecycle,
  signalSource: WorkerSignalSource,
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
