import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
if (process.argv.length !== 2 || resolve(process.cwd()) !== root)
  throw Error('Jalankan dari root checkout tanpa target eksternal.');
const run = 'sales_' + new Date().toISOString().replace(/\D/g, ''),
  output = join(root, '.local/demo-sales-files', run);
await mkdir(output, { recursive: true });
const docker = 'C:/Users/LENOVO/AppData/Local/Programs/DockerDesktop/resources/bin/docker.exe';
const volume = 'tbpsr_demo_clamav_20261013t053710z_data',
  image = 'clamav/clamav@sha256:705e0723f02fc13bf6e5e8a8e13a8c44420acf5e7ed06dfa2197081da00c7a73';
const command = (args, timeout = 30000) =>
  spawnSync(docker, ['--context', 'desktop-linux', ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout,
    maxBuffer: 524288,
  });
function capacity(requiredGiB = 6) {
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop';$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory;@{ram=[long]$m.AvailableBytes;headroom=[long]$m.CommitLimit-[long]$m.CommittedBytes;freeC=[long](Get-PSDrive C).Free;freeD=[long](Get-PSDrive D).Free}|ConvertTo-Json -Compress",
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 },
  );
  if (result.status !== 0) throw Error('Kapasitas tidak tersedia');
  const v = JSON.parse(result.stdout),
    G = 1024 ** 3;
  if (
    v.ram < requiredGiB * G ||
    v.headroom < (requiredGiB - 1) * G ||
    v.freeC < 12 * G ||
    v.freeD < 10 * G ||
    27144749056 - v.freeC > 5 * G ||
    19466752000 - v.freeD > 6 * G
  ) {
    proof.blockedCapacity = { ...v, requiredGiB };
    throw Error('Kapasitas scanner tidak cukup');
  }
  return v;
}
const proof = { run, volume, image, result: 'FAIL', phases: [], refreshPerformed: false };
function runContainer(suffix, args) {
  const name = 'tbpsr-demo-sales-' + suffix + '-' + run;
  const result = command(
    [
      'run',
      '--pull',
      'never',
      '--name',
      name,
      '--label',
      'tbpsr.purpose=demo-scanner',
      '--label',
      'tbpsr.review-run=' + run,
      '--user',
      '100:101',
      '--read-only',
      '--cap-drop',
      'ALL',
      '--memory',
      '4g',
      '--cpus',
      '1',
      '--tmpfs',
      '/tmp:rw,noexec,nosuid,size=64m',
      ...args,
    ],
    180000,
  );
  if (result.error) {
    const owned = command([
      'inspect',
      name,
      '--format',
      '{{index .Config.Labels "tbpsr.review-run"}}',
    ]);
    if (owned.stdout.trim() === run) command(['stop', '--time', '2', name]);
  }
  return result;
}
let probeIndex = 0;
const probe = () =>
  runContainer('definition-info-' + ++probeIndex, [
    '--network',
    'none',
    '--mount',
    `type=volume,source=${volume},target=/var/lib/clamav,readonly`,
    '--entrypoint',
    'sh',
    image,
    '-c',
    'clamscan --version || exit 2; daily=/var/lib/clamav/daily.cld; [ -f "$daily" ] || daily=/var/lib/clamav/daily.cvd; sigtool --info "$daily"',
  ]);
function fresh(result) {
  const match = /Build time: (.+)/.exec(result.stdout),
    built = match ? Date.parse(match[1]) : NaN;
  return (
    result.status === 0 &&
    /ClamAV 1\.5\.4\//.test(result.stdout) &&
    result.stdout.includes('Verification OK.') &&
    Date.now() - built >= 0 &&
    Date.now() - built <= 86400000
  );
}
try {
  const labels = command([
    'volume',
    'inspect',
    volume,
    '--format',
    '{{index .Labels "tbpsr.purpose"}}',
  ]);
  if (labels.status !== 0 || labels.stdout.trim() !== 'demo-scanner')
    throw Error('Volume tidak sah');
  proof.phases.push({ phase: 'before-info-no-scan', ...capacity(2) });
  let info = probe();
  await writeFile(join(output, 'definition-before.log'), info.stdout + info.stderr);
  if (!fresh(info)) {
    proof.phases.push({ phase: 'before-refresh', ...capacity() });
    proof.refreshPerformed = true;
    const config = join(output, 'freshclam-demo.conf');
    await writeFile(
      config,
      [
        'DatabaseDirectory /var/lib/clamav',
        'DatabaseOwner clamav',
        'DatabaseMirror database.clamav.net',
        'DNSDatabaseInfo current.cvd.clamav.net',
        'UpdateLogFile /var/lib/clamav/freshclam-demo.log',
        'LogTime yes',
        'MaxAttempts 1',
        'ConnectTimeout 10',
        'ReceiveTimeout 30',
        'TestDatabases yes',
        '',
      ].join(String.fromCharCode(10)),
      { flag: 'wx' },
    );
    const update = runContainer('definitions-refresh', [
      '--network',
      'bridge',
      '--mount',
      `type=volume,source=${volume},target=/var/lib/clamav`,
      '--mount',
      `type=bind,source=${config},target=/freshclam.conf,readonly`,
      '--entrypoint',
      'freshclam',
      image,
      '--config-file=/freshclam.conf',
      '--stdout',
    ]);
    await writeFile(join(output, 'definition-refresh.log'), update.stdout + update.stderr);
    if (update.status !== 0) throw Error('Refresh resmi gagal');
    proof.phases.push({ phase: 'after-refresh-info-no-scan', ...capacity(2) });
    info = probe();
    await writeFile(join(output, 'definition-after.log'), info.stdout + info.stderr);
  }
  if (!fresh(info)) throw Error('Signature/umur definisi belum sah');
  proof.result = 'PASS';
} catch (error) {
  proof.error = error.message;
  process.exitCode = 1;
} finally {
  await writeFile(join(output, 'scanner-definitions.json'), JSON.stringify(proof, null, 2));
  console.log(
    JSON.stringify({
      result: proof.result,
      output,
      refreshPerformed: proof.refreshPerformed,
      error: proof.error,
    }),
  );
}
