// Inactive SDK binding. Importing this file never imports Next, opens a listener,
// adopts a source view or creates a process. A native dispatcher must first pass
// the live resource gate and own every server/process supplied to this binding.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function nextChildEnvironment(root, run) {
  if (!/^catalog-\d{14}$/.test(run)) throw new Error('INVALID_CATALOG_REVIEW_RUN');
  return Object.freeze({
    NODE_ENV: 'development',
    INTERNAL_API_BASE: 'http://127.0.0.1:4312',
    TBPSR_PUBLIC_CATALOG_REVIEW_RUN: run,
    NEXT_TELEMETRY_DISABLED: '1',
    NEXT_DISABLE_SWC_WASM: '1',
    NEXT_PRIVATE_OUTPUT_TRACE_ROOT: resolve(root),
    NODE_OPTIONS: `--max-old-space-size=512 --import=${JSON.stringify(pathToFileURL(resolve(root, 'tools/local-review/catalog-next-network.mjs')).href)}`,
  });
}

export function safeNextFailure(stage, error) {
  const names = [
    'Error',
    'TypeError',
    'SyntaxError',
    'RangeError',
    'ReferenceError',
    'AggregateError',
  ];
  const codes = [
    'EACCES',
    'EPERM',
    'EADDRINUSE',
    'ENOENT',
    'ERR_ACCESS_DENIED',
    'ERR_MODULE_NOT_FOUND',
    'MODULE_NOT_FOUND',
    'CATALOG_OUTBOUND_BLOCKED',
  ];
  return {
    stage,
    type: names.includes(error?.name) ? error.name : 'Error',
    code: codes.includes(error?.code) ? error.code : 'UNCLASSIFIED',
  };
}

export function createNextSdkBinding({ loadNext, root, view, webServer, note }) {
  let app;
  let started = false;
  let stopped;
  let stopping = false;
  let stage = 'LOAD';
  let preparing;
  let listening;
  const emit = (value) => note({ ...value, sdkOnly: true, actualProcessExitVerified: false });
  async function stop() {
    if (stopped) return stopped;
    stopping = true;
    stopped = (async () => {
      // Stop accepting connections before closing framework resources. A stuck
      // close is resolved only by the owned native supervisor's fixed deadline.
      try {
        // Do not race app.close() against an unfinished prepare/listen. The
        // native cleanup deadline remains responsible if either never settles.
        if (preparing) await preparing.catch(() => {});
        if (listening) await listening.catch(() => {});
        stage = 'HTTP_CLOSE';
        if (webServer.listening) {
          await new Promise((accept, reject) => {
            webServer.close((error) => (error ? reject(error) : accept()));
            webServer.closeIdleConnections();
          });
        }
        stage = 'SDK_CLOSE';
        emit({ stage });
        if (app) await app.close();
        emit({ stage: 'SDK_CLOSED' });
      } catch (error) {
        emit(safeNextFailure(stage, error));
        throw error;
      }
    })();
    return stopped;
  }
  return {
    async start() {
      if (started || stopping) throw new Error('NEXT_START_ALREADY_USED');
      started = true;
      try {
        emit({ stage });
        const loaded = await loadNext();
        if (stopping) throw new Error('NEXT_STOP_REQUESTED');
        if (loaded?.version !== '16.3.8' || typeof loaded.next !== 'function')
          throw new TypeError('NEXT_VERSION_OR_EXPORT_CHANGED');
        const next = loaded.next;
        app = next({
          dev: true,
          dir: resolve(view),
          hostname: '127.0.0.1',
          port: 4311,
          httpServer: webServer,
          turbopack: true,
          quiet: false,
          conf: {
            poweredByHeader: false,
            distDir: '.next',
            experimental: { cpus: 1 },
            turbopack: { root: resolve(root) },
            outputFileTracingRoot: resolve(root),
          },
        });
        if (
          !app ||
          typeof app.prepare !== 'function' ||
          typeof app.getRequestHandler !== 'function' ||
          typeof app.close !== 'function'
        )
          throw new TypeError('NEXT_SDK_CONTRACT_CHANGED');
        const handle = app.getRequestHandler();
        webServer.on('request', (request, response) => {
          // Startup-only: any unexpected request stops before dispatch. No UI
          // acceptance or request-driven compilation is authorized by this entry.
          response.writeHead(503, { connection: 'close' });
          response.end();
        });
        if (typeof handle !== 'function') throw new TypeError('NEXT_HANDLER_CONTRACT_CHANGED');
        stage = 'PREPARE';
        emit({ stage });
        preparing = Promise.resolve(app.prepare());
        await preparing;
        if (stopping) throw new Error('NEXT_STOP_REQUESTED');
        stage = 'LISTEN';
        emit({ stage });
        listening = new Promise((accept, reject) => {
          webServer.once('error', reject);
          webServer.listen({ host: '127.0.0.1', port: 4311, exclusive: true }, () => {
            webServer.removeListener('error', reject);
            accept();
          });
        });
        await listening;
        emit({ stage: 'READY', port: 4311 });
      } catch (error) {
        emit(safeNextFailure(stage, error));
        throw error;
      }
    },
    stop,
  };
}
