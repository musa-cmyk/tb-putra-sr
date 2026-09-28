import { createServer, type Server, type ServerResponse } from 'node:http';
import type { MigrationVerifier } from '@tbpsr/database';
import type { DispatcherHealthLifecycle } from './dispatcher-lifecycle.js';

const READINESS_TIMEOUT_MS = 2_000;

export interface DispatcherHealthServer extends DispatcherHealthLifecycle {
  port(): number;
}

export interface DispatcherHealthServerOptions {
  pool: Parameters<MigrationVerifier>[0];
  port: number;
  verifyMigrations: MigrationVerifier;
  host?: string;
}

function sendJson(response: ServerResponse, statusCode: number, body: object): void {
  response.writeHead(statusCode, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
  });
  response.end(JSON.stringify(body));
}

async function withTimeout(operation: Promise<void>): Promise<void> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(
          () => reject(new Error('Outbox dispatcher readiness verification timed out')),
          READINESS_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export function createDispatcherHealthServer(
  options: DispatcherHealthServerOptions,
): DispatcherHealthServer {
  let lifecycleStarted = false;
  let startupCompleted = false;
  let shuttingDown = false;
  let listening = false;
  let startPromise: Promise<void> | undefined;
  let closePromise: Promise<void> | undefined;

  const server: Server = createServer((request, response) => {
    if (request.method !== 'GET') {
      sendJson(response, 404, { status: 'not_found' });
      return;
    }
    if (request.url === '/health/live') {
      sendJson(response, lifecycleStarted ? 200 : 503, {
        status: lifecycleStarted ? 'ok' : 'unavailable',
      });
      return;
    }
    if (request.url === '/health/ready') {
      if (!startupCompleted || shuttingDown) {
        sendJson(response, 503, { status: 'unavailable' });
        return;
      }
      void withTimeout(
        (async () => {
          await options.pool.query('SELECT 1');
          await options.verifyMigrations(options.pool);
        })(),
      ).then(
        () => sendJson(response, 200, { status: 'ok' }),
        () => sendJson(response, 503, { status: 'unavailable' }),
      );
      return;
    }
    sendJson(response, 404, { status: 'not_found' });
  });

  const start = (): Promise<void> => {
    startPromise ??= new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        listening = true;
        lifecycleStarted = true;
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen({ host: options.host ?? '0.0.0.0', port: options.port });
    });
    return startPromise;
  };

  const markStarted = (): void => {
    if (!shuttingDown) startupCompleted = true;
  };

  const beginShutdown = (): void => {
    shuttingDown = true;
  };

  const close = (): Promise<void> => {
    closePromise ??= (async () => {
      beginShutdown();
      if (startPromise) {
        try {
          await startPromise;
        } catch {
          return;
        }
      }
      if (!listening) return;
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
      listening = false;
    })();
    return closePromise;
  };

  const port = (): number => {
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Outbox dispatcher health server is not listening');
    }
    return address.port;
  };

  return { start, markStarted, beginShutdown, close, port };
}
