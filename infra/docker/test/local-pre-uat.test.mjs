import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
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
