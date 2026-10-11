import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import childProcess from 'node:child_process';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import {
  localStart,
  localStatus,
  localStop,
  parseLocalEnv,
  validateLocalEnv,
} from '../local-pre-uat.mjs';

const root = new URL('../../../', import.meta.url);

test('inventory runtime configuration is an explicit local UAT job, never a startup dependency', () => {
  const configuration = parse(readFileSync(new URL('infra/docker/compose.yaml', root), 'utf8'));
  const job = configuration.services['bootstrap-uat-inventory-config'];
  assert.deepEqual(job.profiles, ['uat-setup']);
  assert.equal(job.environment.APP_ENV, 'development');
  assert.equal(job.environment.NODE_ENV, 'development');
  assert.equal(job.build.args.START_COMMAND, 'pnpm bootstrap:uat-inventory-config');
  for (const service of ['api', 'worker', 'outbox-dispatcher', 'operations', 'public', 'gateway'])
    assert.equal(
      Object.hasOwn(
        configuration.services[service].depends_on ?? {},
        'bootstrap-uat-inventory-config',
      ),
      false,
    );
  const startup = readFileSync(new URL('infra/docker/local-pre-uat.mjs', root), 'utf8');
  assert.equal(startup.includes('bootstrap-uat-inventory-config'), false);
});

function localValues() {
  return new Map(
    Object.entries({
      NODE_ENV: 'development',
      APP_ENV: 'development',
      POSTGRES_PASSWORD: 'local-password-12345',
      OPERATIONS_API_AUTH_MODE: 'DIRECT',
      API_ALLOWED_ORIGINS: 'https://ops.localhost',
      BOOTSTRAP_COMPANY_CODE: 'LOCAL',
      BOOTSTRAP_COMPANY_NAME: 'Local Company',
      BOOTSTRAP_ADMIN_USERNAME: 'local-admin',
      BOOTSTRAP_ADMIN_PASSWORD: 'local-only-password',
      BOOTSTRAP_OPERATIONS_HOSTNAME: 'ops.localhost',
      OPERATIONS_BOOTSTRAP_COMPANY_CODE: 'LOCAL',
      OPERATIONS_BOOTSTRAP_BRANCH_CODE: 'BRANCH',
      OPERATIONS_BOOTSTRAP_BRANCH_NAME: 'Local Branch',
      OPERATIONS_BOOTSTRAP_BRANCH_ADDRESS_JSON: '{}',
      OPERATIONS_BOOTSTRAP_WAREHOUSE_CODE: 'WAREHOUSE',
      OPERATIONS_BOOTSTRAP_WAREHOUSE_NAME: 'Local Warehouse',
      OPERATIONS_BOOTSTRAP_WAREHOUSE_ADDRESS_JSON: '{}',
      OPERATIONS_BOOTSTRAP_STOCK_LOCATION_CODE: 'STOCK',
      OPERATIONS_BOOTSTRAP_STOCK_LOCATION_NAME: 'Local Stock Location',
      OPERATIONS_BOOTSTRAP_ACTOR_USERNAME: 'local-admin',
      JWT_PRIVATE_KEY_PEM: 'LOCAL PRIVATE KEY',
      JWT_PUBLIC_KEY_PEM: 'LOCAL PUBLIC KEY',
      TOKEN_HMAC_KEY_BASE64: 'local-base64',
      ENCRYPTION_KEY_BASE64: 'local-base64',
      PASSWORD_PEPPER: 'local-only-pepper-value-over-24-chars',
      PASSWORD_PEPPER_ID: 'local-pepper',
    }),
  );
}

function fakeRuntime() {
  const calls = [];
  return {
    calls,
    log() {},
    compose(args) {
      calls.push(args.join(' '));
      return '';
    },
    containerState(service) {
      return service === 'pubsub-topic-init' ? 'exited  0' : 'running healthy 0';
    },
    async waitFor(check) {
      assert.equal(await check(), true);
    },
    async localStatus() {
      return { ready: true };
    },
  };
}

test('requires explicit local operator inputs and rejects cloud/prod drift without printing secrets', () => {
  const values = localValues();
  assert.doesNotThrow(() => validateLocalEnv(values));
  for (const [key, value] of [
    ['APP_ENV', 'production'],
    ['OPERATIONS_API_AUTH_MODE', 'CLOUD_RUN'],
    ['BOOTSTRAP_OPERATIONS_HOSTNAME', 'other.localhost'],
    ['API_ALLOWED_ORIGINS', '*'],
    ['OPERATIONS_BOOTSTRAP_COMPANY_CODE', 'OTHER'],
    ['OPERATIONS_BOOTSTRAP_ACTOR_USERNAME', 'other-admin'],
    ['GOOGLE_APPLICATION_CREDENTIALS', 'cloud-key.json'],
  ]) {
    const invalid = new Map(values);
    invalid.set(key, value);
    assert.throws(() => validateLocalEnv(invalid));
  }
  assert.equal(parseLocalEnv('A=one\r\n# B=ignored\r\nC="two"').get('C'), 'two');
});

test('clean and repeated startup serialize release, verification, bootstrap, topic, and runtimes', async () => {
  const runtime = fakeRuntime();
  await localStart(localValues(), runtime);
  await localStart(localValues(), runtime);
  const expected = [
    'config --quiet',
    'up -d postgres pubsub-emulator',
    'build db-release db-verify bootstrap-tenant bootstrap-operations bootstrap-uat-authority pubsub-topic-init api worker outbox-dispatcher operations public',
    'run --rm --no-deps db-release',
    'run --rm --no-deps db-verify',
    'run --rm --no-deps bootstrap-tenant',
    'run --rm --no-deps bootstrap-operations',
    'run --rm --no-deps bootstrap-uat-authority',
    'up -d --force-recreate pubsub-topic-init',
    'up -d api worker outbox-dispatcher operations public gateway',
  ];
  assert.deepEqual(runtime.calls, [...expected, ...expected]);
  assert.equal(runtime.calls.filter((step) => step.includes('db-release')).length, 4);
  assert.equal(
    runtime.calls.filter((step) => step === 'run --rm --no-deps bootstrap-tenant').length,
    2,
  );
  assert.equal(
    runtime.calls.filter((step) => step === 'up -d --force-recreate pubsub-topic-init').length,
    2,
  );
});

test('failed database release prevents verification, bootstrap, topic, and runtime rollout', async () => {
  const runtime = fakeRuntime();
  const original = runtime.compose;
  runtime.compose = (args) => {
    if (args.join(' ') === 'run --rm --no-deps db-release') throw new Error('release failed');
    return original(args);
  };
  await assert.rejects(localStart(localValues(), runtime), /release failed/);
  assert.equal(
    runtime.calls.some((step) => step.includes('bootstrap-tenant') && step.startsWith('run')),
    false,
  );
  assert.equal(
    runtime.calls.some((step) => step.includes('gateway')),
    false,
  );
});

test('failed topic initialization prevents dispatcher and gateway rollout', async () => {
  const runtime = fakeRuntime();
  runtime.containerState = (service) =>
    service === 'pubsub-topic-init' ? 'exited  1' : 'running healthy 0';
  await assert.rejects(localStart(localValues(), runtime), /topic initialization failed/);
  assert.equal(
    runtime.calls.some((step) => step.includes('gateway')),
    false,
  );
});

test('status checks service presence, database/emulator health, readiness, and HTTPS', async () => {
  const statusCommands = [];
  const probes = [];
  const runtime = {
    compose: (args) => {
      statusCommands.push(args.join(' '));
      return 'postgres\npubsub-emulator\napi\nworker\noutbox-dispatcher\noperations\npublic\ngateway';
    },
    containerState: (service) =>
      service === 'pubsub-topic-init' ? 'exited  0' : 'running healthy 0',
    serviceReady: (service, port) => {
      probes.push(`${service}:${port}`);
      return true;
    },
    operationsHttpsReady: async () => true,
  };
  const values = localValues();
  values.set('API_PORT', '4010');
  assert.equal(Object.values(await localStatus(values, runtime)).every(Boolean), true);
  assert.deepEqual(statusCommands, ['ps --status running --services']);
  assert.ok(probes.includes('api:4010'));
  assert.equal(
    statusCommands.some((command) => /\b(?:run|up|publish)\b/.test(command)),
    false,
  );
  runtime.serviceReady = (service) => service !== 'api';
  assert.equal((await localStatus(values, runtime))['api-ready'], false);
});

test('status reports not-ready instead of crashing when no local stack is running', async () => {
  const runtime = {
    compose: () => '',
    containerState: () => '',
    serviceReady: () => false,
    operationsHttpsReady: async () => false,
  };
  const values = localValues();
  await assert.doesNotReject(() => localStatus(values, runtime));
  const status = await localStatus(values, runtime);
  assert.equal(status.postgres, false);
  assert.equal(status['operations-https'], false);
});

test('stop leaves PostgreSQL and Caddy volumes intact', () => {
  const runtime = fakeRuntime();
  localStop(localValues(), runtime);
  assert.deepEqual(runtime.calls, [
    'stop gateway operations public api worker outbox-dispatcher pubsub-emulator postgres',
  ]);
  assert.equal(runtime.calls.join(' ').includes('down'), false);
  assert.equal(runtime.calls.join(' ').includes('volume'), false);
});

test('Compose contains explicit isolated jobs and synthetic internal emulator only', () => {
  const compose = parse(readFileSync(new URL('infra/docker/compose.yaml', root), 'utf8'));
  for (const name of [
    'db-release',
    'db-verify',
    'bootstrap-tenant',
    'bootstrap-operations',
    'bootstrap-uat-authority',
  ]) {
    assert.deepEqual(compose.services[name].profiles, ['setup']);
    assert.equal(compose.services[name].restart, 'no');
    assert.equal(compose.services[name].env_file, undefined);
    assert.match(compose.services[name].environment.DATABASE_URL, /@postgres:5432\/tbpsr$/);
  }
  for (const name of ['worker', 'outbox-dispatcher']) {
    assert.equal(compose.services[name].env_file, undefined);
    assert.equal(compose.services[name].environment.JWT_PRIVATE_KEY_PEM, undefined);
    assert.equal(compose.services[name].environment.BOOTSTRAP_ADMIN_PASSWORD, undefined);
  }
  assert.equal(compose.services.postgres.image, 'postgres:17.9-bookworm');
  const authority = compose.services['bootstrap-uat-authority'];
  assert.equal(authority.environment.APP_ENV, 'development');
  assert.equal(
    authority.environment.BOOTSTRAP_ADMIN_USERNAME,
    '${BOOTSTRAP_ADMIN_USERNAME:?set BOOTSTRAP_ADMIN_USERNAME}',
  );
  assert.equal(
    authority.environment.BOOTSTRAP_COMPANY_CODE,
    '${BOOTSTRAP_COMPANY_CODE:?set BOOTSTRAP_COMPANY_CODE}',
  );
  assert.equal(authority.environment.BOOTSTRAP_ADMIN_PASSWORD, undefined);
  assert.equal(authority.environment.JWT_PRIVATE_KEY_PEM, undefined);
  assert.equal(authority.build.args.TARGET, '@tbpsr/bootstrap-uat-authority');
  assert.equal(authority.build.args.START_COMMAND, 'pnpm bootstrap:uat-authority');
  assert.equal(compose.services['pubsub-emulator'].ports, undefined);
  assert.equal(compose.services['pubsub-topic-init'].environment.PUBSUB_PROJECT_ID, 'tbpsr-local');
  assert.equal(compose.services['outbox-dispatcher'].environment.OUTBOX_SINK_MODE, 'PUBSUB');
  assert.equal(compose.services.operations.environment.OPERATIONS_API_AUTH_MODE, 'DIRECT');
  const caddy = readFileSync(new URL('infra/docker/Caddyfile', root), 'utf8');
  assert.match(caddy, /https:\/\/ops\.localhost\s*\{\s*tls internal/);
});

test('checker and policy ceremonies are opt-in jobs, excluded from normal startup', async () => {
  const compose = parse(readFileSync(new URL('infra/docker/compose.yaml', root), 'utf8'), {
    merge: true,
  });
  for (const name of ['bootstrap-uat-checker', 'uat-approval-setup']) {
    assert.deepEqual(compose.services[name].profiles, ['uat-setup']);
    assert.equal(compose.services[name].restart, 'no');
    assert.equal(compose.services[name].environment.APP_ENV, 'development');
    assert.match(compose.services[name].environment.DATABASE_URL, /@postgres:5432\/tbpsr$/);
    assert.equal(
      compose.services[name].environment.UAT_CHECKER_USERNAME,
      '${UAT_CHECKER_USERNAME:-}',
    );
  }
  assert.equal(
    compose.services['bootstrap-uat-checker'].environment.JWT_PRIVATE_KEY_PEM,
    undefined,
  );
  assert.equal(
    compose.services['bootstrap-uat-checker'].environment.BOOTSTRAP_ADMIN_PASSWORD,
    undefined,
  );
  assert.equal(compose.services['uat-approval-setup'].environment.UAT_CHECKER_PASSWORD, undefined);
  assert.equal(compose.services.api.environment.UAT_CHECKER_PASSWORD, undefined);
  const runtime = fakeRuntime();
  await localStart(localValues(), runtime);
  assert.equal(
    runtime.calls.some((command) => /bootstrap-uat-checker|uat-approval-setup/.test(command)),
    false,
  );
});

test('failed UAT authority bootstrap prevents topic and runtime rollout', async () => {
  const runtime = fakeRuntime();
  const original = runtime.compose;
  runtime.compose = (args) => {
    if (args.join(' ') === 'run --rm --no-deps bootstrap-uat-authority') {
      throw new Error('authority bootstrap failed');
    }
    return original(args);
  };
  await assert.rejects(localStart(localValues(), runtime), /authority bootstrap failed/);
  assert.equal(runtime.calls.includes('run --rm --no-deps bootstrap-operations'), true);
  assert.equal(runtime.calls.includes('up -d --force-recreate pubsub-topic-init'), false);
  assert.equal(
    runtime.calls.some((step) => step.includes('gateway')),
    false,
  );
});

// Mock the native boundary so these regressions exercise the real Docker/Compose
// wrappers. No test may invoke a real Docker command or make an HTTPS request.
function mockDocker(t, options = {}) {
  const calls = [];
  const services = [
    'postgres',
    'pubsub-emulator',
    'api',
    'worker',
    'outbox-dispatcher',
    'operations',
    'public',
    'gateway',
  ];
  const result = (stdout = '') => ({ status: 0, stdout, stderr: '', signal: null });
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  t.mock.method(childProcess, 'spawnSync', (executable, args, settings) => {
    assert.equal(executable, 'docker');
    assert.equal(settings.cwd, resolve(fileURLToPath(root)));
    assert.equal(settings.encoding, 'utf8');
    assert.ok(settings.timeout > 0);
    let command;
    if (args[0] === 'compose') {
      assert.deepEqual(args.slice(0, 5), [
        'compose',
        '--env-file',
        resolve(fileURLToPath(root), '.env'),
        '-f',
        resolve(fileURLToPath(root), 'infra/docker/compose.yaml'),
      ]);
      command = args.slice(5).join(' ');
    } else {
      assert.equal(args[0], 'inspect');
      command = `inspect ${args.at(-1)}`;
    }
    calls.push(command);
    const failure = options.failure?.(command);
    if (failure instanceof Error) throw failure;
    if (failure) return failure;
    if (command === 'ps --status running --services') {
      return result(options.empty ? '' : services.join('\n'));
    }
    if (command.startsWith('ps -a -q ')) {
      return result(options.empty ? '' : `id-${command.slice('ps -a -q '.length)}`);
    }
    if (command.startsWith('inspect id-')) {
      const service = command.slice('inspect id-'.length);
      return result(
        options.states?.[service] ??
          (service === 'pubsub-topic-init' ? 'exited  0' : 'running healthy 0'),
      );
    }
    if (command.startsWith('exec -T gateway cat ')) return result('PUBLIC TEST CA');
    if (command.startsWith('exec -T ')) return result(options.probe ?? 'ready');
    assert.match(command, /^(?:config --quiet|up |build |run |stop )/);
    return result();
  });
  t.mock.method(https, 'request', (_settings, callback) => {
    assert.notEqual(_settings.rejectUnauthorized, false);
    const request = new EventEmitter();
    request.end = () =>
      options.tlsFailure
        ? request.emit('error', new Error('TEST_TLS_FAILURE'))
        : callback({ statusCode: options.httpsStatus ?? 200, resume() {} });
    request.destroy = () => request.emit('error', new Error('TEST_TLS_FAILURE'));
    return request;
  });
  syncBuiltinESMExports();
  return calls;
}

const readinessNames = [
  'postgres',
  'pubsub-emulator',
  'api',
  'worker',
  'outbox-dispatcher',
  'operations',
  'public',
  'gateway',
  'pubsub-topic-init',
  'api-ready',
  'worker-ready',
  'dispatcher-ready',
  'public-ready',
  'operations-https',
];

test('native wrapper preserves root paths and all fourteen read-only status checks', async (t) => {
  const calls = mockDocker(t);
  const checks = await localStatus(localValues());
  assert.deepEqual(Object.keys(checks), readinessNames);
  assert.equal(Object.values(checks).every(Boolean), true);
  assert.equal(
    calls.some((command) => /^(?:up|build|run|stop)\b/.test(command)),
    false,
  );
});

test('successful Docker discovery with no containers returns fourteen NOT READY checks', async (t) => {
  const calls = mockDocker(t, { empty: true });
  const checks = await localStatus(localValues());
  assert.deepEqual(Object.keys(checks), readinessNames);
  assert.equal(Object.values(checks).some(Boolean), false);
  assert.equal(
    calls.some((command) => command.startsWith('exec ')),
    false,
  );
});

for (const state of [
  'running healthy 0',
  'running unhealthy 0',
  'running starting 0',
  'exited healthy 0',
  'running  0',
  '',
  'running not-healthy 0',
]) {
  for (const service of ['postgres', 'pubsub-emulator']) {
    test(`native wrapper status and startup agree on ${service} health: ${state || 'missing'}`, async (t) => {
      const calls = mockDocker(t, { states: { [service]: state } });
      const expected = state === 'running healthy 0';
      const checks = await localStatus(localValues());
      assert.equal(checks[service], expected);
      assert.equal(checks[service === 'postgres' ? 'pubsub-emulator' : 'postgres'], true);
      const startup = localStart(localValues(), {
        log() {},
        async waitFor(check, label) {
          if (!(await check())) throw new Error(`${label}: TEST_NOT_READY`);
        },
      });
      if (expected) await startup;
      else {
        await assert.rejects(
          startup,
          new RegExp(
            `${service === 'postgres' ? 'PostgreSQL' : 'Pub/Sub emulator'}: TEST_NOT_READY`,
          ),
        );
        assert.equal(
          calls.some((command) => /^(?:build|run)\b/.test(command)),
          false,
        );
      }
    });
  }
}

test('container disappearing between discovery and inspect is NOT READY, not a daemon error', async (t) => {
  mockDocker(t, {
    failure: (command) =>
      command === 'inspect id-postgres'
        ? { status: 1, stdout: '', stderr: 'Error: No such object: id-postgres', signal: null }
        : null,
  });
  const checks = await localStatus(localValues());
  assert.equal(checks.postgres, false);
  assert.equal(checks['pubsub-emulator'], true);
});

const diagnostic = 'SYNTHETIC_PRIVATE_DIAGNOSTIC_DO_NOT_PRINT';
const wrapperFailures = [
  [
    'missing executable',
    {
      error: Object.assign(new Error(diagnostic), { code: 'ENOENT' }),
      status: null,
      stderr: diagnostic,
    },
    /Docker executable is unavailable/,
  ],
  [
    'timeout',
    {
      error: Object.assign(new Error(diagnostic), { code: 'ETIMEDOUT' }),
      status: null,
      stderr: diagnostic,
    },
    /Docker command timed out/,
  ],
  [
    'interrupted process',
    { status: null, signal: 'SIGTERM', stderr: diagnostic },
    /Docker command timed out/,
  ],
  [
    'daemon failure',
    { status: 1, stdout: '', stderr: `Cannot connect to the Docker daemon. ${diagnostic}` },
    /Docker Engine is unavailable/,
  ],
  [
    'configuration failure',
    { status: 1, stdout: '', stderr: `required variable TEST_INPUT is not set: ${diagnostic}` },
    /Compose configuration failed/,
  ],
  ['unknown failure', { status: 1, stdout: '', stderr: diagnostic }, /Local Docker command failed/],
];

for (const [name, failure, message] of wrapperFailures) {
  test(`native wrapper reports safe ${name} rather than missing containers`, async (t) => {
    mockDocker(t, {
      failure: (command) => (command === 'ps --status running --services' ? failure : null),
    });
    await assert.rejects(localStatus(localValues()), (error) => {
      assert.match(error.message, message);
      assert.equal(error.message.includes(diagnostic), false);
      return true;
    });
  });
}

test('native wrapper sanitizes synchronous spawn exceptions', async (t) => {
  mockDocker(t, { failure: () => Object.assign(new Error(diagnostic), { code: 'ENOENT' }) });
  await assert.rejects(localStatus(localValues()), (error) => {
    assert.match(error.message, /Docker executable is unavailable/);
    assert.equal(error.message.includes(diagnostic), false);
    return true;
  });
});

for (const command of ['inspect id-postgres', 'exec -T api node -e', 'exec -T gateway cat ']) {
  test(`native wrapper propagates Engine failure during ${command}`, async (t) => {
    mockDocker(t, {
      failure: (candidate) =>
        candidate.startsWith(command)
          ? { status: 1, stdout: '', stderr: `Cannot connect to the Docker daemon. ${diagnostic}` }
          : null,
    });
    await assert.rejects(localStatus(localValues()), /Docker Engine is unavailable/);
  });
}

test('native readiness probes distinguish HTTP NOT READY from Docker failure', async (t) => {
  mockDocker(t, { probe: 'not-ready' });
  const checks = await localStatus(localValues());
  for (const key of ['api-ready', 'worker-ready', 'dispatcher-ready', 'public-ready'])
    assert.equal(checks[key], false);
  assert.equal(checks['operations-https'], true);
});

for (const options of [{ httpsStatus: 503 }, { tlsFailure: true }]) {
  test(`native HTTPS readiness rejects ${options.tlsFailure ? 'TLS failure' : 'HTTP 503'}`, async (t) => {
    mockDocker(t, options);
    const checks = await localStatus(localValues());
    assert.equal(checks['operations-https'], false);
    assert.equal(
      Object.entries(checks)
        .filter(([key]) => key !== 'operations-https')
        .every(([, value]) => value),
      true,
    );
  });
}

test('native startup configuration failure stops before rollout with a safe error', async (t) => {
  const calls = mockDocker(t, {
    failure: (command) =>
      command === 'config --quiet' ? { status: 1, stdout: '', stderr: diagnostic } : null,
  });
  await assert.rejects(localStart(localValues(), { log() {} }), /Compose configuration failed/);
  assert.deepEqual(calls, ['config --quiet']);
});
