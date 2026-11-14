import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnvironment } from './verify-local.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const stage = process.argv[2];
if (
  ![
    'schema',
    'writer',
    'reader',
    'browser',
    'recovery',
    'lookup',
    'pos-browser',
    'pos-context',
    'precision',
  ].includes(stage) ||
  process.argv.length !== 3
)
  throw Error('Pilih tahap schema/writer/browser; target eksternal tidak diterima.');
const env = cleanEnvironment();
const run = new Date().toISOString().replace(/\D/g, '') + '_' + randomBytes(3).toString('hex');
const name = 'tbpsr-local024-' + run;
const volume = name + '-data';
const database = 'pricing_test_local024_' + run;
const purpose = 'local024-draft-disposable';
const output = join(root, '.local', 'local024-native', run);
mkdirSync(output, { recursive: true });
const docker = join(
  env.LOCALAPPDATA ?? env.LocalAppData,
  'Programs/DockerDesktop/resources/bin/docker.exe',
);
const evidence = {
  run,
  stage,
  database,
  container: name,
  volume,
  purpose,
  phases: [],
  retained: true,
  result: 'RUNNING',
};
const save = () => writeFileSync(join(output, 'runner.json'), JSON.stringify(evidence, null, 2));
const raw = (args, extra = {}) =>
  spawnSync(docker, ['--context', 'desktop-linux', ...args], {
    cwd: root,
    env,
    windowsHide: true,
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 1048576,
    ...extra,
  });
function d(args, extra) {
  const result = raw(args, extra);
  if (result.status !== 0) throw Error('Operasi Docker ' + args[0] + ' gagal.');
  return result.stdout.trim();
}
function capacity(phase, incrementalGiB) {
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop';$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory;@{available=[long]$m.AvailableBytes;committed=[long]$m.CommittedBytes;commitLimit=[long]$m.CommitLimit;freeD=[long](Get-PSDrive D).Free}|ConvertTo-Json -Compress",
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 },
  );
  if (result.status !== 0) throw Error('Pengukuran kapasitas tidak tersedia.');
  const measured = JSON.parse(result.stdout);
  // Available sudah mencakup proses aktif. Tambahkan hanya estimasi beban baru + reserve1GiB.
  evidence.phases.push({ phase, incrementalGiB, reserveGiB: 1, ...measured });
  save();
  if (
    measured.available < (incrementalGiB + 1) * 1024 ** 3 ||
    measured.committed / measured.commitLimit >= 0.9 ||
    measured.freeD < 6 * 1024 ** 3
  )
    throw Error('Kapasitas fase tidak cukup; tidak menambah beban.');
}
let created = false;
try {
  capacity('sebelum-pg-dingin', 4);
  const image = JSON.parse(d(['image', 'inspect', 'postgres:17.9-bookworm']))[0];
  d([
    'volume',
    'create',
    '--label',
    'tbpsr.purpose=' + purpose,
    '--label',
    'tbpsr.review-run=' + run,
    volume,
  ]);
  const password = randomBytes(24).toString('hex');
  d(
    [
      'run',
      '-d',
      '--pull',
      'never',
      '--name',
      name,
      '--label',
      'tbpsr.purpose=' + purpose,
      '--label',
      'tbpsr.review-run=' + run,
      '--memory',
      '768m',
      '--cpus',
      '1',
      '--publish',
      '127.0.0.1::5432',
      '--mount',
      `type=volume,source=${volume},target=/var/lib/postgresql/data`,
      '--env',
      'POSTGRES_PASSWORD',
      '--env',
      'POSTGRES_USER=demo_test',
      '--env',
      'POSTGRES_DB=' + database,
      image.Id,
      'postgres',
      '-c',
      'shared_buffers=32MB',
      '-c',
      'max_connections=20',
    ],
    { env: { ...env, POSTGRES_PASSWORD: password } },
  );
  created = true;
  const info = JSON.parse(d(['inspect', name]))[0];
  const ports = info.NetworkSettings.Ports['5432/tcp'];
  if (
    info.Config.Labels['tbpsr.purpose'] !== purpose ||
    info.Config.Labels['tbpsr.review-run'] !== run ||
    info.Image !== image.Id ||
    ports.length !== 1 ||
    ports[0].HostIp !== '127.0.0.1' ||
    info.Mounts.some((m) => m.Type !== 'volume' || m.Name !== volume)
  )
    throw Error('Isolasi target tidak cocok.');
  evidence.port = ports[0].HostPort;
  evidence.image = image.Id;
  save();
  for (let i = 0; i < 30; i++) {
    if (
      raw(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'demo_test', '-d', database])
        .status === 0
    )
      break;
    if (i === 29) throw Error('PG belum siap.');
    await new Promise((r) => setTimeout(r, 500));
  }
  d(['exec', '-i', name, 'psql', '-U', 'demo_test', '-d', database, '-v', 'ON_ERROR_STOP=1'], {
    input: `COMMENT ON DATABASE "${database}" IS '${JSON.stringify({ purpose, run })}';`,
  });
  capacity('pg-siap-sebelum-native', 1);
  const testEnv = {
    ...env,
    PRICING_TEST_DATABASE_URL: `postgresql://demo_test:${password}@127.0.0.1:${ports[0].HostPort}/${database}`,
    PRICING_TEST_DISPOSABLE: 'true',
    LOCAL024_RUN: run,
    LOCAL024_OUTPUT: output,
    LOCAL024_CONTAINER: name,
    LOCAL024_DOCKER: docker,
    ...(stage === 'pos-context' ? { LOCAL024_BROWSER_FOCUS: 'context' } : {}),
  };
  const files =
    stage === 'pos-browser' || stage === 'pos-context'
      ? ['apps/api/test/security/sales-pos-operations.browser.integration.test.ts']
      : stage === 'precision'
        ? [
            'apps/api/test/security/sales-draft-precision.postgres.integration.test.ts',
            'apps/api/test/security/sales-pos-lookup.postgres.integration.test.ts',
          ]
        : stage === 'lookup'
          ? [
              'apps/api/test/security/sales-pos-lookup.postgres.integration.test.ts',
              'apps/api/test/security/sales-draft.postgres.integration.test.ts',
            ]
          : stage === 'schema'
            ? ['apps/api/test/security/sales-rounding.postgres.integration.test.ts']
            : stage === 'writer'
              ? ['apps/api/test/security/sales-draft.postgres.integration.test.ts']
              : stage === 'reader'
                ? ['apps/api/test/security/sales-read.postgres.integration.test.ts']
                : stage === 'browser'
                  ? ['apps/api/test/security/sales-draft.browser.integration.test.ts']
                  : ['apps/api/test/security/sales-draft-recovery.postgres.integration.test.ts'];
  const child = spawn(
    process.execPath,
    [
      join(root, 'node_modules/vitest/vitest.mjs'),
      'run',
      '--no-file-parallelism',
      ...files,
      ...(stage === 'reader' ? ['--testNamePattern=^(?!.*browser nyata).*'] : []),
      '--reporter=json',
      '--reporter=default',
      '--outputFile=' + join(output, 'tests.json'),
    ],
    { cwd: root, env: testEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let logs = '';
  child.stdout.on('data', (v) => {
    logs += v;
  });
  child.stderr.on('data', (v) => {
    logs += v;
  });
  const monitor = setInterval(() => {
    try {
      capacity('native-aktif', 0);
    } catch {
      evidence.capacityStopped = true;
      child.kill();
    }
  }, 10000);
  const code = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', resolve);
  });
  clearInterval(monitor);
  writeFileSync(join(output, 'test-output.txt'), logs.replaceAll(password, '[REDACTED]'));
  evidence.exitCode = code;
  if (code !== 0 || evidence.capacityStopped)
    throw Error('Tahap native belum lulus; lihat bukti lokal.');
  capacity('setelah-native', 0);
  evidence.result = 'PASS';
} catch (error) {
  evidence.result = 'FAIL';
  evidence.error = error.message;
  process.exitCode = 1;
} finally {
  if (created) {
    const stopped = raw(['stop', '--time', '10', name]);
    evidence.stopped = stopped.status === 0;
  }
  save();
  console.log(
    JSON.stringify({ result: evidence.result, stage, output, stopped: evidence.stopped ?? false }),
  );
}
