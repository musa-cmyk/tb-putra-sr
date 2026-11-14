import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
import { cleanEnvironment } from './verify-local.mjs';
const root = process.cwd(),
  run = process.argv[2];
if (
  process.argv.length !== 3 ||
  !/^\d{17}_[a-f0-9]{6}$/.test(run ?? '') ||
  !root.endsWith('pricing-foundation')
)
  throw Error('Run/checkout tidak sah.');
const output = resolve(root, '.local/local024-native', run),
  read = (p) => JSON.parse(fs.readFileSync(join(output, p), 'utf8'));
const previous = read('sales-registered-cash-recovery-proof.json'),
  runner = read('runner.json');
if (
  previous.run !== run ||
  previous.result !== 'FAIL' ||
  previous.checks.length !== 8 ||
  previous.workers.filter((w) => w.killed).length !== 4 ||
  previous.postgresRestart ||
  runner.local025Part5 !== 'recovery' ||
  !runner.stopped
)
  throw Error('Bukti delapan langkah/ownership tidak cocok.');
const env = cleanEnvironment(),
  docker = join(
    env.LOCALAPPDATA ?? env.LocalAppData,
    'Programs/DockerDesktop/resources/bin/docker.exe',
  ),
  name = 'tbpsr-local024-' + run,
  database = 'pricing_test_local024_' + run;
const sha = (v) => createHash('sha256').update(v).digest('hex');
const proof = {
  run,
  result: 'FAIL',
  previousProofSha256: sha(
    fs.readFileSync(join(output, 'sales-registered-cash-recovery-proof.json')),
  ),
  preservedPreviousChecks: 8,
  newChecks: [],
  resources: [],
  tables: 0,
  initialStartOfRetainedContainer: false,
  postgresRestart: false,
  backupRestore: false,
  ownedStopped: false,
};
function d(args, input) {
  const r = spawnSync(docker, ['--context', 'desktop-linux', ...args], {
    cwd: root,
    env,
    windowsHide: true,
    encoding: 'utf8',
    input,
    timeout: 30000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r.status !== 0) throw Error('Operasi Docker ' + args[0] + ' tidak berhasil.');
  return r.stdout.trim();
}
const format = (f) => d(['inspect', '--format', f, name]);
const labels = JSON.parse(format('{{json .Config.Labels}}'));
if (
  labels['tbpsr.purpose'] !== 'local024-draft-disposable' ||
  labels['tbpsr.review-run'] !== run ||
  JSON.parse(format('{{json .HostConfig.Memory}}')) !== 768 * 1024 ** 2
)
  throw Error('Container bukan milik run atau batas memori berubah.');
const identity = format('{{.Id}}');
const assertIdentity = () => {
  if (format('{{.Id}}') !== identity) throw Error('Identitas container berubah.');
};
function capacity(phase, extra) {
  const r = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop';$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory;@{available=[long]$m.AvailableBytes;committed=[long]$m.CommittedBytes;limit=[long]$m.CommitLimit;freeC=[long](Get-PSDrive C).Free;freeD=[long](Get-PSDrive D).Free}|ConvertTo-Json -Compress",
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 },
  );
  if (r.status !== 0) throw Error('Pengukuran kapasitas tidak tersedia.');
  const m = JSON.parse(r.stdout);
  proof.resources.push({ phase, incrementalGiB: extra, reserveGiB: 1, ...m });
  if (
    m.available < (extra + 1) * 1024 ** 3 ||
    m.committed / m.limit >= 0.9 ||
    m.freeD < 10 * 1024 ** 3 ||
    19466752000 - m.freeD > 7 * 1024 ** 3 ||
    m.freeC < 12 * 1024 ** 3 ||
    23016873984 + 4127875072 - m.freeC > 5 * 1024 ** 3
  )
    throw Error('Kapasitas fase belum cukup.');
}
function start() {
  assertIdentity();
  capacity('sebelum-PG-docker-sudah-aktif', 2);
  d(['start', name]);
  const ports = JSON.parse(format('{{json .NetworkSettings.Ports}}'));
  if (ports['5432/tcp']?.length !== 1 || ports['5432/tcp'][0].HostIp !== '127.0.0.1')
    throw Error('PG tidak terikat loopback tunggal.');
}
async function ready() {
  for (let i = 0; i < 60; i++) {
    const r = spawnSync(
      docker,
      [
        '--context',
        'desktop-linux',
        'exec',
        name,
        'pg_isready',
        '-h',
        '127.0.0.1',
        '-U',
        'demo_test',
        '-d',
        database,
      ],
      { env, encoding: 'utf8', windowsHide: true, timeout: 10000 },
    );
    if (r.status === 0) return;
    await new Promise((done) => setTimeout(done, 250));
  }
  throw Error('PG belum siap.');
}
const psql = (input) =>
  d(
    [
      'exec',
      '-i',
      name,
      'psql',
      '-X',
      '-q',
      '-A',
      '-t',
      '-U',
      'demo_test',
      '-d',
      database,
      '-v',
      'ON_ERROR_STOP=1',
    ],
    input,
  );
function snapshot() {
  capacity('PG-siap-snapshot', 0);
  const marker = JSON.parse(
    psql(
      "SELECT shobj_description(oid,'pg_database') FROM pg_database WHERE datname=current_database();",
    ),
  );
  if (marker.purpose !== 'local024-draft-disposable' || marker.run !== run)
    throw Error('Database bukan milik run.');
  const body = psql(
    "SELECT format('SELECT jsonb_build_object(''table'',%L,''rows'',coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),''[]''::jsonb)) FROM %I t;',table_name,table_name) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name\n\\gexec\n",
  );
  const rows = body
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  if (rows.length !== 94) throw Error('Daftar tabel tidak sesuai.');
  return rows.map((r) => ({
    table: r.table,
    count: r.rows.length,
    sha256: sha(JSON.stringify(r.rows)),
  }));
}
try {
  if (format('{{.State.Running}}') === 'false') {
    start();
    proof.initialStartOfRetainedContainer = true;
    await ready();
  }
  const before = snapshot();
  proof.tables = before.length;
  assertIdentity();
  d(['stop', '--time', '10', name]);
  start();
  await ready();
  const after = snapshot();
  if (JSON.stringify(before) !== JSON.stringify(after))
    throw Error('Snapshot94 tabel berubah setelah restart.');
  proof.before = before;
  proof.after = after;
  proof.postgresRestart = true;
  proof.newChecks.push('OWNED_POSTGRES_RESTART_ALL_94_TABLES_UNCHANGED');
  proof.result = 'PASS';
} finally {
  assertIdentity();
  if (format('{{.State.Running}}') === 'true') d(['stop', '--time', '10', name]);
  proof.ownedStopped = format('{{.State.Running}}') === 'false';
  fs.writeFileSync(
    join(output, 'sales-registered-cash-pg-restart-continuation-proof.json'),
    JSON.stringify(proof, null, 2),
  );
}
console.log(
  JSON.stringify({
    result: proof.result,
    run,
    preservedChecks: 8,
    newChecks: proof.newChecks.length,
    tables: proof.tables,
    stopped: proof.ownedStopped,
  }),
);
