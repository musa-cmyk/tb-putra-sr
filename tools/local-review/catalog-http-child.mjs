// Synthetic HTTP child only. Never imports Next or starts an application backend.
import { createServer } from 'node:http';
import { appendFileSync, existsSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createCatalogFixture, catalogFixtureHttpHandler } from './public-catalog-review.mjs';

const { values } = parseArgs({
  options: { run: { type: 'string' }, journal: { type: 'string' }, deadline: { type: 'string' } },
});
const run = values.run;
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const expectedJournal = resolve(root, '../hasil-uji', `catalog-native-proof-${run}`, 'child.jsonl');
const remaining = Number(values.deadline) - Date.now();
if (
  !/^catalog-\d{14}$/.test(run ?? '') ||
  !values.journal ||
  resolve(values.journal) !== expectedJournal ||
  !Number.isFinite(remaining) ||
  remaining < 1 ||
  remaining > 21000
)
  throw new Error('INVALID_SYNTHETIC_HTTP_CHILD');

const fixture = createCatalogFixture({ maxRequests: 8 });
const handler = catalogFixtureHttpHandler(fixture);
const servers = [];
let requests = 0;
let stopping;
let timer;
let control = '';
let journalAvailable = true;
function note(record) {
  try {
    const line = JSON.stringify({ run, ...record }) + '\n';
    if (
      Buffer.byteLength(line) > 4096 ||
      (existsSync(expectedJournal) && statSync(expectedJournal).size > 16384)
    )
      throw new Error('JOURNAL_CAP');
    appendFileSync(expectedJournal, line, { encoding: 'utf8', flush: true });
  } catch (error) {
    journalAvailable = false;
    throw error;
  }
}
function safeCode(error) {
  return ['EACCES', 'EPERM', 'EADDRINUSE', 'ERR_ACCESS_DENIED'].includes(error?.code)
    ? error.code
    : 'UNCLASSIFIED';
}
async function stop(code, cause) {
  if (stopping) return stopping;
  stopping = (async () => {
    clearTimeout(timer);
    process.stdin.removeAllListeners('data');
    process.stdin.removeAllListeners('end');
    process.stdin.pause();
    process.stdin.destroy();
    fixture.close();
    let forcedConnections = false;
    await Promise.all(
      servers.map(
        (server) =>
          new Promise((accept) => {
            const timeout = setTimeout(() => {
              forcedConnections = true;
              server.closeAllConnections();
            }, 2000);
            server.close(() => {
              clearTimeout(timeout);
              accept();
            });
            server.closeIdleConnections();
          }),
      ),
    );
    process.exitCode = code || (forcedConnections ? 1 : 0);
    if (journalAvailable) {
      try {
        note({
          stage: 'STOPPED',
          listenersClosed: servers.length,
          code: process.exitCode,
          cause,
          forcedConnections,
          requests,
        });
      } catch {
        process.exitCode = 1;
      }
    } else process.exitCode = 1;
  })();
  return stopping;
}

async function listen(port, requestHandler) {
  const server = createServer(
    { maxHeaderSize: 8192, requestTimeout: 2000, headersTimeout: 2000 },
    (request, response) => {
      if (++requests > 8) {
        response.writeHead(429);
        response.end();
        return;
      }
      void requestHandler(request, response);
    },
  );
  server.keepAliveTimeout = 100;
  servers.push(server);
  await new Promise((accept, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      server.removeListener('error', reject);
      accept();
    });
  });
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  control += chunk;
  if (Buffer.byteLength(control) > 1024) {
    void stop(1, 'CONTROL_CAP');
    return;
  }
  const newline = control.indexOf('\n');
  if (newline < 0) return;
  try {
    const message = JSON.parse(control.slice(0, newline));
    if (message.run !== run || message.op !== 'stop') throw new Error();
    void stop(0, 'OWNED_STDIN_STOP');
  } catch {
    void stop(1, 'INVALID_CONTROL');
  }
});
process.stdin.once('end', () => {
  void stop(1, 'PARENT_PIPE_CLOSED');
});
timer = setTimeout(() => {
  void stop(1, 'CHILD_DEADLINE');
}, remaining);
try {
  await listen(4312, handler);
  await listen(4311, (request, response) => {
    const ok =
      request.method === 'GET' &&
      request.url === '/__catalog_native_health' &&
      request.headers.host === '127.0.0.1:4311';
    response.writeHead(ok ? 200 : 404, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      connection: 'close',
    });
    response.end(JSON.stringify(ok ? { run, synthetic: true } : { error: { code: 'NOT_FOUND' } }));
  });
  note({
    stage: 'READY',
    pid: process.pid,
    ports: [4311, 4312],
    http: true,
    nodeVersion: process.version,
  });
} catch (error) {
  if (journalAvailable) {
    try {
      note({ stage: 'HTTP_START_FAILURE', code: safeCode(error), type: error?.name ?? 'Error' });
    } catch {
      /* Do not retry a failed journal write. */
    }
  }
  await stop(1, 'START_FAILURE');
}
