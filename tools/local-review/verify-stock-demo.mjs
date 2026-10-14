import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnvironment } from './verify-local.mjs';
const root = fileURLToPath(new URL('../..', import.meta.url));
if (process.argv.length !== 2) throw Error('Runner hanya native stok, tanpa target client');
const env = cleanEnvironment(),
  run = new Date().toISOString().replace(/\D/g, '') + '_' + randomBytes(3).toString('hex'),
  purpose = 'stock-demo-disposable',
  name = 'tbpsr-demo-stock-' + run,
  volume = name + '-data',
  database = 'tbpsr_demo_stock_' + run,
  output = resolve(root, '.local', 'demo-stock', run);
mkdirSync(output, { recursive: true });
const docker = join(
    env.LOCALAPPDATA ?? env.LocalAppData,
    'Programs/DockerDesktop/resources/bin/docker.exe',
  ),
  prefix = ['--context', 'desktop-linux'];
const evidence = {
  run,
  purpose,
  database,
  container: name,
  volume,
  output,
  phases: [],
  result: 'RUNNING',
  retained: true,
  scannerMockPositive: false,
  uat: false,
};
const save = () =>
  writeFileSync(join(output, 'native-runner.json'), JSON.stringify(evidence, null, 2));
const raw = (args, extra = {}) =>
  spawnSync(docker, [...prefix, ...args], {
    cwd: root,
    env,
    windowsHide: true,
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 1048576,
    ...extra,
  });
function d(args, extra = {}) {
  const result = raw(args, extra);
  if (result.status !== 0) throw Error('Docker ' + args[0] + ' gagal');
  return result.stdout.trim();
}
function capacity(phase, minGiB) {
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop';$os=Get-CimInstance Win32_OperatingSystem;$c=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='C:'\";$d=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='D:'\";$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory;@{available=[long]$os.FreePhysicalMemory*1024;committed=[long]$m.CommittedBytes;commitLimit=[long]$m.CommitLimit;freeC=[long]$c.FreeSpace;freeD=[long]$d.FreeSpace}|ConvertTo-Json -Compress",
    ],
    { windowsHide: true, encoding: 'utf8', timeout: 15000 },
  );
  if (result.status !== 0) throw Error('Telemetri belum sah');
  const v = JSON.parse(result.stdout),
    G = 1024 ** 3;
  evidence.phases.push({ phase, at: new Date().toISOString(), minGiB, ...v });
  save();
  if (
    v.available < minGiB * G ||
    v.freeC < 12 * G ||
    v.freeD < 10 * G ||
    27144749056 - v.freeC > 5 * G ||
    19466752000 - v.freeD > 6 * G ||
    v.committed / v.commitLimit >= 0.9
  )
    throw Error('Kapasitas fase belum sah');
}
let created = false;
try {
  capacity('sebelum-docker-postgres', 5);
  const image = JSON.parse(d(['image', 'inspect', 'postgres:17.9-bookworm']))[0];
  const active = d(['ps', '-q', '--filter', 'label=tbpsr.purpose=demo-scanner']);
  if (active) throw Error('Scanner lain aktif; jangan paralel');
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
  const info = JSON.parse(d(['inspect', name]))[0],
    ports = info.NetworkSettings.Ports['5432/tcp'];
  if (
    info.Config.Labels['tbpsr.purpose'] !== purpose ||
    info.Config.Labels['tbpsr.review-run'] !== run ||
    info.Image !== image.Id ||
    ports.length !== 1 ||
    ports[0].HostIp !== '127.0.0.1' ||
    info.Mounts.filter((m) => m.Type === 'volume').some((m) => m.Name !== volume)
  )
    throw Error('Isolasi target tidak cocok');
  evidence.image = image.Id;
  evidence.id = info.Id;
  evidence.port = ports[0].HostPort;
  save();
  for (let i = 0; i < 30; i++) {
    if (raw(['exec', name, 'pg_isready', '-U', 'demo_test', '-d', database]).status === 0) break;
    if (i === 29) throw Error('PG belum siap');
    await new Promise((r) => setTimeout(r, 500));
  }
  capacity('sebelum-native-tanpa-web', 3);
  const testEnv = {
    ...env,
    DATABASE_URL: `postgresql://demo_test:${password}@127.0.0.1:${ports[0].HostPort}/${database}`,
    TBPSR_STOCK_NATIVE: 'true',
    TBPSR_DEMO_STOCK_RUN: run,
    TBPSR_DEMO_CLAM_VOLUME: 'tbpsr_demo_clamav_20261013t053710z_data',
    LOCAL_REVIEW_DOCKER: docker,
    TBPSR_STOCK_OUTPUT: output,
  };
  const child = spawn(
    process.execPath,
    [
      join(root, 'node_modules/vitest/vitest.mjs'),
      'run',
      'apps/api/test/security/stock-report.postgres.integration.test.ts',
      '--maxWorkers=1',
      '--no-file-parallelism',
      '--bail=1',
    ],
    { cwd: root, env: testEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const redact = (text) =>
    text
      .replaceAll(password, '[disamarkan]')
      .replace(/postgres(?:ql)?:\/\/\S+/g, '[alamat fixture disamarkan]')
      .replace(/signature=[a-f0-9]+/g, 'signature=[disamarkan]');
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (bytes) => {
      const text = redact(bytes.toString());
      appendFileSync(join(output, 'native.log'), text);
      process.stdout.write(text);
    });
  const stop = () =>
    spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
      timeout: 15000,
    });
  const monitor = setInterval(() => {
    try {
      capacity('native-running', 1);
    } catch (error) {
      evidence.pressureStop = error.message;
      stop();
    }
  }, 3000);
  const timeout = setTimeout(() => {
    evidence.timeout = true;
    stop();
  }, 420000);
  let code;
  try {
    code = await new Promise((done, reject) => {
      child.once('exit', done);
      child.once('error', reject);
    });
  } finally {
    clearInterval(monitor);
    clearTimeout(timeout);
  }
  evidence.result = code === 0 ? 'PASS_NATIVE' : 'FAIL_NATIVE';
  evidence.exitCode = code;
  // Simpan hanya hash/source/status; tidak password atau env dalam checkpoint.
  writeFileSync(join(root, '.local', 'stock-demo-current.json'), JSON.stringify(evidence, null, 2));
  capacity('sesudah-native', 1);
  process.exitCode = code === 0 ? 0 : 1;
} catch (error) {
  evidence.result = 'FAIL_OR_BLOCKED';
  evidence.error = error.message;
  process.exitCode = 1;
} finally {
  if (created) {
    const info = JSON.parse(d(['inspect', name]))[0];
    if (
      info.Config.Labels['tbpsr.purpose'] !== purpose ||
      info.Config.Labels['tbpsr.review-run'] !== run
    ) {
      evidence.cleanupBlocked = 'Cleanup ownership mismatch';
      process.exitCode = 1;
    } else {
      const ids = d([
        'ps',
        '-q',
        '--filter',
        'label=tbpsr.review-run=' + run,
        '--filter',
        'label=tbpsr.purpose=demo-scanner',
      ])
        .split(/\s+/)
        .filter(Boolean);
      for (const id of ids) d(['stop', '--time', '5', id]);
      d(['stop', '--time', '5', name]);
      evidence.containerStopped = true;
    }
  }
  evidence.completedAt = new Date().toISOString();
  save();
  console.log(
    JSON.stringify({
      run,
      result: evidence.result,
      output,
      containerStopped: evidence.containerStopped,
      error: evidence.error,
    }),
  );
}
