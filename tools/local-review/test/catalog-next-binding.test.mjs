import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { assertNextResourceGate, prepareNextView } from '../catalog-next-preparation.mjs';
import {
  assertCatalogDestination,
  connectOptions,
  catalogFetch,
} from '../catalog-next-network.mjs';
import {
  createNextSdkBinding,
  nextChildEnvironment,
  safeNextFailure,
} from '../catalog-next-entry.mjs';

const profile = JSON.parse(readFileSync(new URL('../catalog-next-profile.json', import.meta.url)));
const run = 'catalog-20261029090000';
const now = 1793264400000;
const enabled = { ...profile, executionEnabled: true };
const host = {
  run,
  capturedAt: now,
  availableBytes: 3221225472,
  committedRatio: 0.5,
  freeCBytes: 12884901888,
  freeDBytes: 15000000000,
};
const fail = (fn, pattern) => assert.throws(fn, pattern);

test('Default remains disabled and JSON host markers cannot authorize a host collector', () => {
  fail(() => assertNextResourceGate(profile, run, now), /UNVERIFIED/);
  fail(
    () =>
      assertNextResourceGate(
        { ...enabled, hostEvidence: host, resourceMonitor: 'APPROVED_LIVE_HOST_MONITOR' },
        run,
        now,
      ),
    /UNVERIFIED/,
  );
  assert.equal(profile.resourceMonitor, null);
  assert.equal(profile.hostEvidence, null);
});

test('Exact resource units, time and numeric contracts reject missing, NaN and exhausted capacity', () => {
  assert.deepEqual(
    assertNextResourceGate(enabled, run, now, () => host),
    host,
  );
  for (const patch of [
    { availableBytes: 8 },
    { capturedAt: NaN },
    { capturedAt: now - 5001 },
    { capturedAt: now + 1 },
    { freeDBytes: undefined },
    { freeDBytes: Infinity },
    { freeCBytes: 12884901887 },
    { committedRatio: 0.9 },
    { committedRatio: NaN },
    { run: 'other' },
    { freeDBytes: 11000000000 },
  ])
    fail(
      () => assertNextResourceGate(enabled, run, now, () => ({ ...host, ...patch })),
      /REJECTED/,
    );
  fail(
    () => assertNextResourceGate({ ...enabled, maxProcesses: 4 }, run, now, () => host),
    /CONTRACT_CHANGED/,
  );
});

test('TCP options accept only literal loopback on the two owned ports', () => {
  for (const port of [4311, '4312']) assertCatalogDestination({ host: '127.0.0.1', port });
  for (const options of [
    { host: 'example.invalid', port: 4311 },
    { host: 'localhost', port: 4311 },
    { host: '127.0.0.1', port: 80 },
    { host: '127.0.0.1', port: true },
    { host: '127.0.0.1', port: 4311, path: '' },
    { host: '127.0.0.1', port: 4311, lookup() {} },
  ])
    fail(() => assertCatalogDestination(options), /OUTBOUND_BLOCKED/);
  assert.deepEqual(connectOptions([[4311, '127.0.0.1']]), { port: 4311, host: '127.0.0.1' });
  assert.deepEqual(connectOptions(['/pipe']), { path: '/pipe' });
});

test('Fetch fence uses a fake transport, rejects external/userinfo and disables redirects', async () => {
  const calls = [];
  const fetch = catalogFetch((...args) => {
    calls.push(args);
    return Promise.resolve('synthetic');
  });
  assert.equal(await fetch('http://127.0.0.1:4312/test', { redirect: 'follow' }), 'synthetic');
  assert.equal(calls[0][1].redirect, 'error');
  for (const url of ['https://example.invalid', 'http://secret@127.0.0.1:4312', 'file:///private'])
    fail(() => fetch(url), /OUTBOUND_BLOCKED/);
  assert.equal(calls.length, 1);
});

test('Child environment is new, bounded and does not mutate inherited/global environment', () => {
  const before = { ...process.env };
  const environment = nextChildEnvironment(resolve('.'), run);
  assert.equal(environment.INTERNAL_API_BASE, 'http://127.0.0.1:4312');
  assert.equal(environment.NEXT_PRIVATE_OUTPUT_TRACE_ROOT, resolve('.'));
  assert.match(environment.NODE_OPTIONS, /^--max-old-space-size=512 --import=/);
  assert.equal(environment.DATABASE_URL, undefined);
  // process.env has a special prototype. Compare values without printing env
  // contents into a failed assertion's diagnostic payload.
  assert.ok(
    Object.keys(process.env).length === Object.keys(before).length &&
      Object.entries(before).every(([key, value]) => process.env[key] === value),
    'GLOBAL_ENV_CHANGED',
  );
  fail(() => nextChildEnvironment('.', '../escape'), /INVALID/);
});

function fixture({ failure, version = '16.3.8', preparation } = {}) {
  const events = [],
    records = [];
  const server = new EventEmitter();
  server.listening = false;
  server.listen = (options, done) => {
    events.push(['listen', options]);
    if (failure === 'LISTEN')
      server.emit('error', Object.assign(new Error('SECRET'), { code: 'EADDRINUSE' }));
    else {
      server.listening = true;
      done();
    }
  };
  server.close = (done) => {
    events.push('http-close');
    server.listening = false;
    done();
  };
  server.closeIdleConnections = () => events.push('idle-close');
  const app = {
    getRequestHandler: () => () =>
      assert.fail('No UI request may dispatch in startup-only binding'),
    prepare: async () => {
      events.push('prepare');
      if (preparation) await preparation;
      if (failure === 'PREPARE')
        throw Object.assign(new Error('SECRET'), { code: 'ERR_ACCESS_DENIED' });
    },
    close: async () => {
      events.push('sdk-close');
      if (failure === 'SDK_CLOSE') throw new TypeError('SECRET');
    },
  };
  const binding = createNextSdkBinding({
    root: resolve('.'),
    view: resolve('.local/fake-view'),
    webServer: server,
    note: (row) => records.push(row),
    loadNext: async () => {
      if (failure === 'LOAD')
        throw Object.assign(new Error('SECRET'), { code: 'ERR_MODULE_NOT_FOUND' });
      return {
        version,
        next: (options) => {
          events.push(['next', options]);
          return app;
        },
      };
    },
  });
  return { binding, events, records, server };
}

test('SDK mock binds exact root/loopback, closes HTTP before SDK and never claims actual exit', async () => {
  const f = fixture();
  await f.binding.start();
  await f.binding.stop();
  await f.binding.stop();
  const options = f.events.find((e) => Array.isArray(e) && e[0] === 'next')[1];
  assert.equal(options.dir, resolve('.local/fake-view'));
  assert.equal(options.conf.turbopack.root, resolve('.'));
  assert.equal(options.conf.experimental.cpus, 1);
  assert.deepEqual(f.events.find((e) => Array.isArray(e) && e[0] === 'listen')[1], {
    host: '127.0.0.1',
    port: 4311,
    exclusive: true,
  });
  assert.ok(f.events.indexOf('http-close') < f.events.indexOf('sdk-close'));
  assert.equal(f.events.filter((e) => e === 'sdk-close').length, 1);
  assert.ok(f.records.every((row) => row.actualProcessExitVerified === false));
});

for (const failure of ['LOAD', 'PREPARE', 'LISTEN', 'SDK_CLOSE']) {
  test(`SDK mock retains sanitized ${failure} failure and supports partial cleanup`, async () => {
    const f = fixture({ failure });
    if (failure === 'SDK_CLOSE') {
      await f.binding.start();
      await assert.rejects(f.binding.stop());
    } else {
      await assert.rejects(f.binding.start());
      await f.binding.stop();
    }
    assert.ok(f.records.some((row) => row.stage === failure && row.type));
    assert.ok(!JSON.stringify(f.records).includes('SECRET'));
  });
}

test('A changed SDK version is rejected before constructing Next', async () => {
  const f = fixture({ version: '16.3.9' });
  await assert.rejects(f.binding.start(), /VERSION/);
  await f.binding.stop();
  assert.ok(!f.events.some(Array.isArray));
});

test('The SDK binding allows one start and never imports after stop', async () => {
  const f = fixture();
  await f.binding.start();
  await assert.rejects(f.binding.start(), /ALREADY_USED/);
  await f.binding.stop();
  const closed = fixture();
  await closed.binding.stop();
  await assert.rejects(closed.binding.start(), /ALREADY_USED/);
  assert.ok(!closed.events.some(Array.isArray));
});

test('Stop during prepare waits for prepare and prevents subsequent listen', async () => {
  let release;
  const preparation = new Promise((accept) => {
    release = accept;
  });
  const f = fixture({ preparation });
  const start = f.binding.start();
  await Promise.resolve();
  const stopped = f.binding.stop();
  assert.ok(!f.events.includes('sdk-close'));
  release();
  await assert.rejects(start, /STOP_REQUESTED/);
  await stopped;
  assert.ok(!f.events.some((e) => Array.isArray(e) && e[0] === 'listen'));
  assert.equal(f.events.filter((e) => e === 'sdk-close').length, 1);
});

test('Error serialization excludes arbitrary payload, path, stack and secret error names/codes', () => {
  assert.deepEqual(
    safeNextFailure('PREPARE', {
      name: 'SECRET',
      code: 'SECRET',
      message: 'SECRET',
      stack: 'SECRET',
      resource: 'SECRET',
    }),
    { stage: 'PREPARE', type: 'Error', code: 'UNCLASSIFIED' },
  );
});

function viewFixture() {
  const root = mkdtempSync(resolve(tmpdir(), 'tbpsr-next-binding-'));
  const source = resolve(root, 'apps/public-web');
  mkdirSync(resolve(source, 'app'), { recursive: true });
  writeFileSync(resolve(source, 'app/page.tsx'), 'export default function Page() { return null; }');
  writeFileSync(
    resolve(source, 'app/layout.tsx'),
    'export default function Layout() { return null; }',
  );
  writeFileSync(
    resolve(source, 'package.json'),
    JSON.stringify({ name: 'synthetic-view', private: true }),
  );
  writeFileSync(resolve(source, 'next-env.d.ts'), '// synthetic fixture');
  writeFileSync(
    resolve(source, 'tsconfig.json'),
    JSON.stringify({ extends: '../../tsconfig.base.json' }),
  );
  return { root, source, output: resolve(root, 'owned-run') };
}
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

test('Tiny real filesystem fixture preserves source and isolates generated files; no dependencies copied', () => {
  const f = viewFixture();
  const input = resolve(f.source, 'tsconfig.json');
  const before = sha(input);
  const view = prepareNextView(f.root, f.output, profile);
  assert.equal(sha(input), before);
  assert.equal(
    JSON.parse(readFileSync(resolve(view, 'tsconfig.json'))).extends,
    resolve(f.root, 'tsconfig.base.json'),
  );
  assert.ok(!existsSync(resolve(view, 'node_modules')));
  const manifest = JSON.parse(readFileSync(resolve(f.output, 'source-view-manifest.json')));
  assert.equal(manifest.sources.length, 5);
  assert.equal(manifest.outputs.length, 5);
  fail(() => prepareNextView(f.root, f.output, profile), /EEXIST/);
});

test('Source view rejects escapes, dotenv and excessive bytes before creating operational output', () => {
  const incomplete = mkdtempSync(resolve(tmpdir(), 'tbpsr-next-binding-'));
  mkdirSync(resolve(incomplete, 'apps/public-web'), { recursive: true });
  fail(
    () => prepareNextView(incomplete, resolve(incomplete, 'owned-run'), profile),
    /REQUIRED_SOURCE_MISSING/,
  );
  assert.ok(!existsSync(resolve(incomplete, 'owned-run')));
  const f = viewFixture();
  fail(() => prepareNextView(f.root, resolve(f.root, '../escape'), profile), /OUTSIDE/);
  writeFileSync(resolve(f.source, '.env.local'), 'synthetic-only');
  fail(() => prepareNextView(f.root, f.output, profile), /DOTENV/);
  assert.ok(!existsSync(f.output));
  const large = viewFixture();
  writeFileSync(resolve(large.source, 'app/too-large.txt'), Buffer.alloc(profile.viewMaximumBytes));
  fail(() => prepareNextView(large.root, large.output, profile), /VIEW_CAP/);
  assert.ok(!existsSync(large.output));
});
