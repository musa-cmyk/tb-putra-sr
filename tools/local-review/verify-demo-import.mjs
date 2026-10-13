import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnvironment, browserEnvironment } from './verify-local.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const run = new Date().toISOString().replace(/[^0-9]/g, '') + '_' + randomBytes(3).toString('hex');
const env = cleanEnvironment(),
  output = join(root, '.local/demo-import', run);
mkdirSync(output, { recursive: true });
const docker =
  process.platform === 'win32'
    ? join(env.LOCALAPPDATA ?? env.LocalAppData, 'Programs/DockerDesktop/resources/bin/docker.exe')
    : 'docker';
const prefix = process.platform === 'win32' ? ['--context', 'desktop-linux'] : [];
const name = 'tbpsr-demo-import-' + run,
  volume = name + '-data';
const foundationMode = process.argv.includes('--foundation');
const database = (foundationMode ? 'pricing_test_demo_' : 'tbpsr_demo_import_') + run;
const purpose = 'demo-import-disposable';
const browserMode = process.argv.includes('--browser');
if (
  process.argv.slice(2).some((arg) => !['--browser', '--foundation'].includes(arg)) ||
  (browserMode && foundationMode)
)
  throw new Error('Pilih tanpa opsi, --browser atau --foundation');
const evidence = {
  run,
  purpose,
  database,
  container: name,
  volume,
  result: 'RUNNING',
  phases: [],
  retained: true,
  browser: 'BELUM DIUJI',
  recovery: 'BELUM DIUJI',
};
const save = () => writeFileSync(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2));
function d(args, extra = {}) {
  const r = spawnSync(docker, [...prefix, ...args], {
    cwd: root,
    env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 1_048_576,
    ...extra,
  });
  if (r.status !== 0) throw new Error('Perintah Docker demo gagal: ' + args[0]);
  return r.stdout.trim();
}
function capacity(phase) {
  if (process.platform !== 'win32') return;
  const r = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop'; $os=Get-CimInstance Win32_OperatingSystem; $c=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='C:'\"; $d=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='D:'\"; @{ram=[long]$os.FreePhysicalMemory*1024;freeC=[long]$c.FreeSpace;freeD=[long]$d.FreeSpace}|ConvertTo-Json -Compress",
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 15_000 },
  );
  if (r.status !== 0) throw new Error('Kapasitas host belum dapat diperiksa');
  const v = JSON.parse(r.stdout),
    G = 1024 ** 3;
  evidence.phases.push({
    phase,
    at: new Date().toISOString(),
    ...v,
    originalBaselineC: 23016873984,
    originalBaselineD: 19466752000,
    userRecoveryC: 4127875072,
    cumulativeC: 27144749056 - v.freeC,
    cumulativeD: 19466752000 - v.freeD,
  });
  save();
  if (
    v.ram < 6 * G ||
    v.freeC < 12 * G ||
    v.freeD < 10 * G ||
    27144749056 - v.freeC > 5 * G ||
    19466752000 - v.freeD > 6 * G
  )
    throw new Error('Kapasitas di bawah batas tahap');
}
function stopOwnedScanners() {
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
  for (const id of ids) {
    const info = JSON.parse(d(['inspect', id]))[0];
    if (
      info.Config.Labels['tbpsr.review-run'] === run &&
      info.Config.Labels['tbpsr.purpose'] === 'demo-scanner'
    )
      d(['stop', '--time', '5', id]);
  }
}
let created = false;
try {
  capacity('sebelum-postgres');
  const image = JSON.parse(d(['image', 'inspect', 'postgres:17.9-bookworm']))[0];
  if (!image.Id.startsWith('sha256:')) throw new Error('Image lokal belum sah');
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
      ...(browserMode ? ['postgres', '-c', 'shared_buffers=32MB', '-c', 'max_connections=20'] : []),
    ],
    { env: { ...env, POSTGRES_PASSWORD: password } },
  );
  created = true;
  const info = JSON.parse(d(['inspect', name]))[0];
  if (
    info.Config.Labels['tbpsr.review-run'] !== run ||
    info.Config.Labels['tbpsr.purpose'] !== purpose ||
    info.Image !== image.Id ||
    info.NetworkSettings.Ports['5432/tcp'].length !== 1 ||
    info.NetworkSettings.Ports['5432/tcp'][0].HostIp !== '127.0.0.1'
  )
    throw new Error('Identitas isolasi tidak cocok');
  const port = info.NetworkSettings.Ports['5432/tcp'][0].HostPort;
  let ready = false;
  for (let i = 0; i < 30; i++) {
    const check = spawnSync(
      docker,
      [...prefix, 'exec', name, 'pg_isready', '-U', 'demo_test', '-d', database],
      { env, windowsHide: true, stdio: 'ignore', timeout: 3000 },
    );
    if (check.status === 0) {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!ready) throw new Error('PostgreSQL belum siap');
  capacity('sebelum-native');
  const testEnv = {
    ...env,
    ...browserEnvironment(env),
    DATABASE_URL: `postgresql://demo_test:${password}@127.0.0.1:${port}/${database}`,
    TBPSR_DEMO_NATIVE: foundationMode ? 'false' : 'true',
    ...(foundationMode
      ? {
          PRICING_TEST_DATABASE_URL: `postgresql://demo_test:${password}@127.0.0.1:${port}/${database}`,
          PRICING_TEST_DISPOSABLE: 'true',
        }
      : {}),
    TBPSR_DEMO_IMPORT_RUN: run,
    TBPSR_DEMO_CLAM_VOLUME: 'tbpsr_demo_clamav_20261013t053710z_data',
    LOCAL_REVIEW_DOCKER: docker,
    TBPSR_DEMO_BROWSER: browserMode ? 'true' : 'false',
    TBPSR_DEMO_OUTPUT: output,
    ...(browserMode ? { TSX_TSCONFIG_PATH: join(root, 'tsconfig.base.json') } : {}),
  };
  let code;
  if (browserMode) {
    // Pool dan proses persiapan selesai sebelum Playwright; tanpa worker Vitest aktif.
    let fixture;
    const phase = async (mode) => {
      const child = spawn(
        process.execPath,
        ['--import', 'tsx', 'apps/api/test/helpers/migration-demo-browser.cli.ts', mode],
        {
          cwd: root,
          env: testEnv,
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        },
      );
      child.on('message', (message) => {
        if (mode === 'prepare' && message.type === 'fixture') fixture = message.fixture;
        else if (message.type === 'result') {
          evidence[mode + 'Details'] = message;
          save();
        }
      });
      if (mode === 'browser') child.send({ type: 'fixture', fixture });
      const timeout = setTimeout(
        () => {
          evidence.timeout = true;
          if (process.platform === 'win32' && child.pid && child.exitCode === null)
            spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
              windowsHide: true,
              stdio: 'ignore',
              timeout: 15000,
            });
          else child.kill();
        },
        mode === 'prepare' ? 120000 : 420000,
      );
      try {
        return await new Promise((done, reject) => {
          child.once('error', reject);
          child.once('exit', done);
        });
      } finally {
        clearTimeout(timeout);
      }
    };
    const setupCode = await phase('prepare');
    evidence.fixtureResult = setupCode === 0 && fixture ? 'PASS' : 'FAIL';
    if (evidence.fixtureResult !== 'PASS') throw new Error('Persiapan fixture browser gagal');
    evidence.fixtureProcessExited = true;
    capacity('fixture-selesai-proses-dan-pool-ditutup');
    code = await phase('browser');
    fixture = undefined;
    evidence.browser = code === 0 && evidence.browserDetails?.result === 'PASS' ? 'PASS' : 'FAIL';
    evidence.result = evidence.browser;
    evidence.exitCode = code;
  } else {
    const child = spawn(
      process.execPath,
      [
        join(root, 'node_modules/vitest/vitest.mjs'),
        'run',
        ...(foundationMode
          ? [
              'apps/api/test/security/file-report-foundation.postgres.integration.test.ts',
              'apps/api/test/security/product-sku.integration.test.ts',
              'apps/api/test/security/approval-action.integration.test.ts',
              'apps/api/test/security/approval-read.integration.test.ts',
              'apps/api/test/security/approval-request.integration.test.ts',
            ]
          : ['apps/api/test/security/migration-demo.postgres.integration.test.ts']),
        '--maxWorkers=1',
        '--bail=1',
        ...(browserMode ? ['--testNamePattern=browser:'] : []),
      ],
      { cwd: root, env: testEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const redact = (text) =>
      text
        .replaceAll(password, '[disamarkan]')
        .replace(/postgres(?:ql)?:\/\/\S+/g, '[alamat fixture disamarkan]')
        .replace(/signature=[a-f0-9]+/g, 'signature=[disamarkan]');
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (data) => {
        const text = redact(data.toString());
        appendFileSync(join(output, 'native.log'), text);
        process.stdout.write(text);
      });
    const timeout = setTimeout(
      () => {
        evidence.timeout = true;
        if (process.platform === 'win32' && child.pid && child.exitCode === null) {
          // PID berasal langsung dari spawn milik run ini; hentikan juga server uji anaknya.
          spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
            timeout: 15000,
          });
        } else child.kill();
      },
      browserMode ? 540_000 : 360_000,
    );
    code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('exit', resolve);
    });
    clearTimeout(timeout);
    evidence.result = code === 0 ? 'PASS' : 'FAIL';
    evidence.nativeResult = code === 0 ? 'PASS' : 'FAIL';
    if (browserMode) evidence.browser = code === 0 ? 'PASS' : 'FAIL';
    evidence.exitCode = code;
  }
  stopOwnedScanners();
  capacity('sesudah-native');
} catch (error) {
  evidence.result =
    evidence.nativeResult === 'PASS' || evidence.browser === 'PASS' ? 'BLOCKED_NEXT_STEP' : 'FAIL';
  evidence.error = error.message;
  console.error(error.message);
} finally {
  stopOwnedScanners();
  if (created) {
    const info = JSON.parse(d(['inspect', name]))[0];
    if (
      info.Config.Labels['tbpsr.review-run'] === run &&
      info.Config.Labels['tbpsr.purpose'] === purpose
    )
      d(['stop', '--time', '5', name]);
  }
  save();
  console.log('Bukti: ' + join(output, 'evidence.json'));
}
if (evidence.result !== 'PASS') process.exitCode = 1;
