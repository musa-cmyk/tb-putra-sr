// Called only by the owned, gated native dispatcher. No work occurs on import.
import { createServer } from 'node:http';
import { appendFileSync, lstatSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  createNextSdkBinding,
  nextChildEnvironment,
  safeNextFailure,
} from './catalog-next-entry.mjs';
import { prepareNextView } from './catalog-next-preparation.mjs';
import { installCatalogNetworkFence } from './catalog-next-network.mjs';
import { createCatalogFixture, catalogFixtureHttpHandler } from './public-catalog-review.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export function nextChildArguments(values, now, environment) {
  const run = values.run;
  const journal = resolve(root, '../hasil-uji', `catalog-next-${run}`, 'child.jsonl');
  const preparation = Number(values['preparation-deadline']);
  const overall = Number(values['overall-deadline']);
  if (
    !/^catalog-\d{14}$/.test(run ?? '') ||
    !values.journal ||
    resolve(values.journal) !== journal ||
    !Number.isSafeInteger(preparation) ||
    !Number.isSafeInteger(overall) ||
    preparation <= now ||
    preparation - now > 30000 ||
    overall <= preparation ||
    overall - now > 180000
  )
    throw new Error('NEXT_CHILD_IDENTITY_OR_DEADLINE');
  for (const [key, value] of Object.entries(nextChildEnvironment(root, run)))
    if (environment[key] !== value) throw new Error('NEXT_CHILD_ENVIRONMENT_CHANGED');
  return { run, journal, preparation, overall, runRoot: resolve(root, '.local/local-review', run) };
}

export async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({
    args,
    options: {
      run: { type: 'string' },
      journal: { type: 'string' },
      'preparation-deadline': { type: 'string' },
      'overall-deadline': { type: 'string' },
    },
  });
  const context = nextChildArguments(values, Date.now(), process.env);
  const profile = JSON.parse(readFileSync(new URL('./catalog-next-profile.json', import.meta.url)));
  if (profile.executionEnabled !== true) throw new Error('EXECUTION_DISABLED');
  installCatalogNetworkFence();
  const fixture = createCatalogFixture({ maxRequests: 8 });
  const fixtureServer = createServer(
    { maxHeaderSize: 8192, requestTimeout: 2000 },
    catalogFixtureHttpHandler(fixture),
  );
  const webServer = createServer({ maxHeaderSize: 8192, requestTimeout: 2000 });
  let binding;
  let stopping;
  let watchdog;
  let stage = 'VIEW';
  let journalAvailable = true;
  let control = '';
  function note(record) {
    if (!journalAvailable) return;
    try {
      const line = JSON.stringify({ run: context.run, pid: process.pid, ...record }) + '\n';
      if (Buffer.byteLength(line) > 4096 || lstatSync(dirname(context.journal)).isSymbolicLink())
        throw new Error('JOURNAL_CAP_OR_LINK');
      let size = 0;
      try {
        size = statSync(context.journal).size;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (size + Buffer.byteLength(line) > 16384) throw new Error('JOURNAL_CAP');
      appendFileSync(context.journal, line, { encoding: 'utf8', flush: true });
    } catch (error) {
      journalAvailable = false;
      throw error;
    }
  }
  async function stop(code, cause) {
    if (stopping) return stopping;
    stopping = (async () => {
      clearTimeout(watchdog);
      process.stdin.removeAllListeners('data');
      process.stdin.removeAllListeners('end');
      process.stdin.pause();
      process.stdin.destroy();
      fixture.close();
      let sdkClosed = false;
      try {
        if (binding) {
          await binding.stop();
          sdkClosed = true;
        }
        if (fixtureServer.listening)
          await new Promise((accept, reject) => {
            fixtureServer.close((error) => (error ? reject(error) : accept()));
            fixtureServer.closeIdleConnections();
          });
        process.exitCode = code;
        note({
          stage: 'STOPPED',
          code,
          cause,
          sdkClosed,
          listenersClosed: !webServer.listening && !fixtureServer.listening,
        });
      } catch (error) {
        process.exitCode = 1;
        if (journalAvailable) {
          try {
            note({ stage: 'FAILURE', substage: 'CLEANUP', ...safeFields(error) });
          } catch {
            /* No second write after an I/O failure. */
          }
        }
      }
    })();
    return stopping;
  }
  function fail(error, substage = stage) {
    process.exitCode = 1;
    if (journalAvailable) {
      try {
        note({ stage: 'FAILURE', substage, ...safeFields(error) });
      } catch {
        /* No retry or arbitrary error payload logging. */
      }
    }
    void stop(1, 'CHILD_FAILURE');
  }
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    control += chunk;
    if (Buffer.byteLength(control) > 1024) {
      fail(new Error('CONTROL_CAP'), 'CONTROL');
      return;
    }
    const end = control.indexOf('\n');
    if (end < 0) return;
    try {
      const command = JSON.parse(control.slice(0, end));
      if (command.op !== 'stop' || command.run !== context.run) throw new Error('CONTROL_IDENTITY');
      void stop(0, 'OWNED_STDIN_STOP');
    } catch (error) {
      fail(error, 'CONTROL');
    }
  });
  process.stdin.once('end', () => {
    void stop(1, 'PARENT_PIPE_CLOSED');
  });
  process.once('uncaughtException', (error) => fail(error, 'UNCAUGHT'));
  process.once('unhandledRejection', (error) => fail(error, 'UNHANDLED'));
  watchdog = setTimeout(() => {
    void stop(1, 'PREPARATION_DEADLINE');
  }, context.preparation - Date.now());
  try {
    // Only missing owned view-parent directories may be created, never links.
    for (const parent of [resolve(root, '.local'), resolve(root, '.local/local-review')]) {
      try {
        const metadata = lstatSync(parent);
        if (metadata.isSymbolicLink() || !metadata.isDirectory())
          throw new Error('VIEW_PARENT_LINK');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        mkdirSync(parent);
      }
    }
    const view = prepareNextView(root, context.runRoot, profile);
    if (Date.now() >= context.preparation || stopping) throw new Error('PREPARATION_DEADLINE');
    clearTimeout(watchdog);
    watchdog = setTimeout(
      () => {
        void stop(1, 'STARTUP_DEADLINE');
      },
      Math.min(90000, context.overall - Date.now() - 60000),
    );
    note({ stage: 'VIEW_READY' });
    stage = 'FIXTURE_LISTEN';
    await new Promise((accept, reject) => {
      fixtureServer.once('error', reject);
      fixtureServer.listen({ host: '127.0.0.1', port: 4312, exclusive: true }, () => {
        fixtureServer.removeListener('error', reject);
        accept();
      });
    });
    binding = createNextSdkBinding({
      root,
      view,
      webServer,
      note(record) {
        stage = record.stage;
        note(
          record.type
            ? { stage: 'FAILURE', substage: record.stage, type: record.type, code: record.code }
            : record,
        );
      },
      loadNext: async () => {
        const require = createRequire(resolve(root, 'apps/public-web/package.json'));
        const metadata = JSON.parse(readFileSync(require.resolve('next/package.json')));
        if (metadata.version !== profile.nextVersion) throw new Error('NEXT_VERSION_CHANGED');
        return { version: metadata.version, next: require('next') };
      },
    });
    await binding.start();
    clearTimeout(watchdog);
    watchdog = setTimeout(
      () => {
        void stop(1, 'PARENT_STOP_DEADLINE');
      },
      Math.min(10000, context.overall - Date.now()),
    );
  } catch (error) {
    fail(error);
  }
}

function safeFields(error) {
  const { type, code } = safeNextFailure('FAILURE', error);
  return { type, code };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await main();
