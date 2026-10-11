import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { request as httpsRequest } from 'node:https';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const envFile = resolve(root, '.env');
const composeFile = resolve(root, 'infra/docker/compose.yaml');
const composeArguments = ['compose', '--env-file', envFile, '-f', composeFile];
const runtimeServices = [
  'postgres',
  'pubsub-emulator',
  'api',
  'worker',
  'outbox-dispatcher',
  'operations',
  'public',
  'gateway',
];
const requiredOperatorKeys = [
  'POSTGRES_PASSWORD',
  'BOOTSTRAP_COMPANY_CODE',
  'BOOTSTRAP_COMPANY_NAME',
  'BOOTSTRAP_ADMIN_USERNAME',
  'BOOTSTRAP_ADMIN_PASSWORD',
  'BOOTSTRAP_OPERATIONS_HOSTNAME',
  'OPERATIONS_BOOTSTRAP_COMPANY_CODE',
  'OPERATIONS_BOOTSTRAP_BRANCH_CODE',
  'OPERATIONS_BOOTSTRAP_BRANCH_NAME',
  'OPERATIONS_BOOTSTRAP_BRANCH_ADDRESS_JSON',
  'OPERATIONS_BOOTSTRAP_WAREHOUSE_CODE',
  'OPERATIONS_BOOTSTRAP_WAREHOUSE_NAME',
  'OPERATIONS_BOOTSTRAP_WAREHOUSE_ADDRESS_JSON',
  'OPERATIONS_BOOTSTRAP_STOCK_LOCATION_CODE',
  'OPERATIONS_BOOTSTRAP_STOCK_LOCATION_NAME',
  'OPERATIONS_BOOTSTRAP_ACTOR_USERNAME',
  'JWT_PRIVATE_KEY_PEM',
  'JWT_PUBLIC_KEY_PEM',
  'TOKEN_HMAC_KEY_BASE64',
  'ENCRYPTION_KEY_BASE64',
  'PASSWORD_PEPPER',
  'PASSWORD_PEPPER_ID',
];

export function parseLocalEnv(contents) {
  const values = new Map();
  for (const line of contents.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const match = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    let value = match[2];
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values.set(match[1], value);
  }
  return values;
}

export function validateLocalEnv(values) {
  for (const key of requiredOperatorKeys) {
    const value = values.get(key);
    if (!value || /^(?:replace[-_]|change-me|example)/i.test(value)) {
      throw new Error(`Set ${key} to an explicit local value in ignored .env`);
    }
  }
  if (values.get('APP_ENV') !== 'development' || values.get('NODE_ENV') !== 'development') {
    throw new Error('Local pre-UAT requires APP_ENV=development and NODE_ENV=development');
  }
  if (values.get('OPERATIONS_API_AUTH_MODE') !== 'DIRECT') {
    throw new Error('Local pre-UAT requires OPERATIONS_API_AUTH_MODE=DIRECT');
  }
  if (
    values.get('BOOTSTRAP_OPERATIONS_HOSTNAME') !== 'ops.localhost' ||
    values.get('API_ALLOWED_ORIGINS') !== 'https://ops.localhost'
  ) {
    throw new Error('Local Caddy host and exact API origin must be ops.localhost');
  }
  if (
    values.get('BOOTSTRAP_COMPANY_CODE') !== values.get('OPERATIONS_BOOTSTRAP_COMPANY_CODE') ||
    values.get('BOOTSTRAP_ADMIN_USERNAME') !== values.get('OPERATIONS_BOOTSTRAP_ACTOR_USERNAME')
  ) {
    throw new Error('Tenant and operations bootstrap company/actor inputs must match');
  }
  if (!/^[A-Za-z0-9._~-]{16,}$/.test(values.get('POSTGRES_PASSWORD'))) {
    throw new Error(
      'POSTGRES_PASSWORD must be at least 16 URL-safe characters for the local Compose URL',
    );
  }
  if (values.get('GOOGLE_APPLICATION_CREDENTIALS')) {
    throw new Error('Local Pub/Sub emulator must not receive cloud credentials');
  }
  for (const key of [
    'OPERATIONS_BOOTSTRAP_BRANCH_ADDRESS_JSON',
    'OPERATIONS_BOOTSTRAP_WAREHOUSE_ADDRESS_JSON',
  ]) {
    let address;
    try {
      address = JSON.parse(values.get(key));
    } catch {
      throw new Error(`${key} must be a JSON object`);
    }
    if (!address || typeof address !== 'object' || Array.isArray(address)) {
      throw new Error(`${key} must be a JSON object`);
    }
  }
}

function dockerFailure(args, result) {
  if (result.error?.code === 'ENOENT') return new Error('Docker executable is unavailable');
  if (result.error?.code === 'ETIMEDOUT' || result.signal) {
    return new Error('Local Docker command timed out or was interrupted');
  }
  // Classify diagnostics in memory only. Never include raw stderr, command
  // arguments, environment values, or the original exception in the error.
  const diagnostic = String(result.stderr ?? '');
  if (
    /cannot connect to the docker daemon|is the docker daemon running|error during connect|failed to connect to (?:the )?docker|open \/\/\.\/pipe\//i.test(
      diagnostic,
    )
  ) {
    return new Error('Docker Engine is unavailable');
  }
  if (
    (args[0] === 'compose' && args[5] === 'config') ||
    /required variable|variable .* is required|no configuration file|(?:env|environment) file .* (?:not found|does not exist)|validating .*compose|(?:invalid|failed to parse).*compose/i.test(
      diagnostic,
    )
  ) {
    return new Error('Local Docker Compose configuration failed');
  }
  return new Error(
    'Local Docker command failed; inspect local container logs without sharing secrets',
  );
}

function docker(args, values, timeoutMs = 1_200_000, allowMissingContainer = false) {
  let result;
  try {
    result = spawnSync('docker', args, {
      cwd: root,
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 50 * 1024 * 1024,
      env: { ...process.env, ...Object.fromEntries(values) },
    });
  } catch (error) {
    throw dockerFailure(args, { error });
  }
  if (result.status !== 0 || result.error || result.signal) {
    if (
      allowMissingContainer &&
      args[0] === 'inspect' &&
      result.status === 1 &&
      !result.error &&
      !result.signal &&
      /^(?:Error:|Error response from daemon:)\s+No such (?:object|container): [^\r\n]+$/i.test(
        String(result.stderr ?? '').trim(),
      )
    )
      return '';
    throw dockerFailure(args, result);
  }
  return String(result.stdout ?? '').trim();
}

function compose(args, values, timeoutMs) {
  return docker([...composeArguments, ...args], values, timeoutMs);
}

const delay = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));

async function waitFor(check, label, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  do {
    if (await check()) return;
    await delay(1_000);
  } while (Date.now() < deadline);
  throw new Error(`${label} did not become ready within ${timeoutMs / 1_000} seconds`);
}

function containerState(service, values) {
  const id = compose(['ps', '-a', '-q', service], values, 10_000);
  if (!id) return '';
  return docker(
    [
      'inspect',
      '--format',
      '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}} {{.State.ExitCode}}',
      id,
    ],
    values,
    10_000,
    true,
  );
}

function serviceReady(service, port, values) {
  const probe = `fetch('http://127.0.0.1:${port}/health/ready',{signal:AbortSignal.timeout(3000)}).then(r=>console.log(r.ok?'ready':'not-ready')).catch(()=>console.log('not-ready'))`;
  return compose(['exec', '-T', service, 'node', '-e', probe], values, 10_000) === 'ready';
}

function operationsHttpsReady(values) {
  const ca = compose(
    ['exec', '-T', 'gateway', 'cat', '/data/caddy/pki/authorities/local/root.crt'],
    values,
    10_000,
  );
  return new Promise((done) => {
    const request = httpsRequest(
      {
        hostname: 'ops.localhost',
        port: 443,
        path: '/login',
        method: 'GET',
        lookup: (_hostname, options, callback) =>
          options.all
            ? callback(null, [{ address: '127.0.0.1', family: 4 }])
            : callback(null, '127.0.0.1', 4),
        headers: { host: 'ops.localhost' },
        ca,
        timeout: 3_000,
      },
      (response) => {
        response.resume();
        done((response.statusCode ?? 500) < 400);
      },
    );
    request.on('timeout', () => request.destroy());
    request.on('error', () => done(false));
    request.end();
  });
}

function healthy(state) {
  return /^running\s+healthy\s+0$/.test(state);
}

export async function localStatus(values, dependencies = {}) {
  const run = dependencies.compose ?? ((args) => compose(args, values, 10_000));
  const state = dependencies.containerState ?? ((service) => containerState(service, values));
  const ready =
    dependencies.serviceReady ?? ((service, port) => serviceReady(service, port, values));
  const httpsReady = dependencies.operationsHttpsReady ?? (() => operationsHttpsReady(values));
  const running = new Set(run(['ps', '--status', 'running', '--services']).split(/\r?\n/));
  const checks = Object.fromEntries(
    runtimeServices.map((service) => [service, running.has(service)]),
  );
  checks.postgres = checks.postgres && healthy(state('postgres'));
  checks['pubsub-emulator'] = checks['pubsub-emulator'] && healthy(state('pubsub-emulator'));
  checks['pubsub-topic-init'] = /^exited\s+0$/.test(state('pubsub-topic-init'));
  checks['api-ready'] = checks.api && ready('api', Number(values.get('API_PORT') ?? 4000));
  checks['worker-ready'] =
    checks.worker && ready('worker', Number(values.get('WORKER_HEALTH_PORT') ?? 4001));
  checks['dispatcher-ready'] =
    checks['outbox-dispatcher'] &&
    ready('outbox-dispatcher', Number(values.get('OUTBOX_HEALTH_PORT') ?? 4002));
  checks['public-ready'] = checks.public && ready('public', 3001);
  checks['operations-https'] = checks.gateway && (await httpsReady());
  return checks;
}

export async function localStart(values, dependencies = {}) {
  const run = dependencies.compose ?? ((args) => compose(args, values));
  const state = dependencies.containerState ?? ((service) => containerState(service, values));
  const status = dependencies.localStatus ?? (() => localStatus(values));
  const wait = dependencies.waitFor ?? waitFor;
  const log = dependencies.log ?? ((message) => process.stdout.write(`${message}\n`));
  validateLocalEnv(values);
  run(['config', '--quiet']);
  run(['up', '-d', 'postgres', 'pubsub-emulator']);
  await wait(() => healthy(state('postgres')), 'PostgreSQL');
  await wait(() => healthy(state('pubsub-emulator')), 'Pub/Sub emulator');
  run([
    'build',
    'db-release',
    'db-verify',
    'bootstrap-tenant',
    'bootstrap-operations',
    'bootstrap-uat-authority',
    'pubsub-topic-init',
    'api',
    'worker',
    'outbox-dispatcher',
    'operations',
    'public',
  ]);
  for (const job of [
    'db-release',
    'db-verify',
    'bootstrap-tenant',
    'bootstrap-operations',
    'bootstrap-uat-authority',
  ]) {
    run(['run', '--rm', '--no-deps', job]);
    log(`${job}: PASS`);
  }
  run(['up', '-d', '--force-recreate', 'pubsub-topic-init']);
  await wait(() => {
    const topicState = state('pubsub-topic-init');
    if (/^exited\s+[1-9][0-9]*$/.test(topicState)) {
      throw new Error('Pub/Sub topic initialization failed');
    }
    return /^exited\s+0$/.test(topicState);
  }, 'Pub/Sub topic initializer');
  run(['up', '-d', 'api', 'worker', 'outbox-dispatcher', 'operations', 'public', 'gateway']);
  await wait(
    async () => Object.values(await status()).every(Boolean),
    'Local pre-UAT stack',
    180_000,
  );
  log('Local pre-UAT stack: READY');
}

export function localStop(values, dependencies = {}) {
  const run = dependencies.compose ?? ((args) => compose(args, values));
  const log = dependencies.log ?? ((message) => process.stdout.write(`${message}\n`));
  run([
    'stop',
    'gateway',
    'operations',
    'public',
    'api',
    'worker',
    'outbox-dispatcher',
    'pubsub-emulator',
    'postgres',
  ]);
  log('Local pre-UAT runtime stopped; PostgreSQL and Caddy volumes are retained.');
}

async function main() {
  const action = process.argv[2];
  if (!['start', 'status', 'stop'].includes(action)) {
    throw new Error('Expected start, status, or stop');
  }
  const values = parseLocalEnv(readFileSync(resolve(root, '.env'), 'utf8'));
  if (action === 'start') return localStart(values);
  if (action === 'stop') return localStop(values);
  const checks = await localStatus(values);
  for (const [name, passed] of Object.entries(checks)) {
    process.stdout.write(`${name}: ${passed ? 'READY' : 'NOT READY'}\n`);
  }
  if (!Object.values(checks).every(Boolean)) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : 'Local pre-UAT command failed'}\n`,
    );
    process.exitCode = 1;
  });
}
