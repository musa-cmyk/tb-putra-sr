import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
  lstatSync,
  copyFileSync,
  realpathSync,
} from 'node:fs';
import { resolve, join, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnvironment } from './verify-local.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const run = process.argv[2];
if (!run || !/^\d{17}_[a-f0-9]{6}$/.test(run))
  throw new Error('Run demo yang eksplisit diperlukan');
const source = join(root, '.local/demo-stock', run),
  stamp = new Date().toISOString().replace(/[^0-9]/g, '');
const output = join(source, 'recovery-' + stamp),
  env = cleanEnvironment();
const docker =
  process.platform === 'win32'
    ? join(env.LOCALAPPDATA ?? env.LocalAppData, 'Programs/DockerDesktop/resources/bin/docker.exe')
    : 'docker';
const prefix = process.platform === 'win32' ? ['--context', 'desktop-linux'] : [];
const container = 'tbpsr-demo-stock-' + run,
  database = 'tbpsr_demo_stock_' + run,
  target = 'tbpsr_demo_stock_' + run + '_r' + stamp.slice(-6);
const hash = (value) => createHash('sha256').update(value).digest('hex');
const previous = JSON.parse(readFileSync(join(source, 'native-runner.json'), 'utf8'));
if (
  previous.run !== run ||
  previous.purpose !== 'stock-demo-disposable' ||
  previous.container !== container ||
  previous.database !== database
)
  throw new Error('Bukti sumber tidak cocok');
mkdirSync(output, { recursive: true });
const evidence = {
  run,
  sourceDatabase: database,
  targetDatabase: target,
  output,
  result: 'RUNNING',
  tables: [],
  files: [],
  resources: [],
};
const save = () => writeFileSync(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2));
function d(args, input) {
  const r = spawnSync(docker, [...prefix, ...args], {
    env,
    windowsHide: true,
    encoding: null,
    timeout: 60000,
    maxBuffer: 64 * 1024 * 1024,
    ...(input ? { input } : {}),
  });
  if (r.status !== 0) throw new Error('Perintah pemulihan gagal: ' + args[0]);
  return r.stdout;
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
    { encoding: 'utf8', windowsHide: true, timeout: 15000 },
  );
  if (r.status !== 0) throw new Error('Kapasitas tidak dapat diverifikasi');
  const v = JSON.parse(r.stdout),
    G = 1024 ** 3;
  evidence.resources.push({
    phase,
    at: new Date().toISOString(),
    ...v,
    cumulativeC: 27144749056 - v.freeC,
    cumulativeD: 19466752000 - v.freeD,
    originalC: 23016873984,
    originalD: 19466752000,
    userRecoveryC: 4127875072,
  });
  save();
  if (
    v.ram < 3 * G ||
    v.freeC < 12 * G ||
    v.freeD < 10 * G ||
    27144749056 - v.freeC > 5 * G ||
    19466752000 - v.freeD > 6 * G
  )
    throw new Error('Kapasitas di bawah batas tahap pemulihan');
}
const query = (db, sql) =>
  d([
    'exec',
    container,
    'psql',
    '-X',
    '-A',
    '-t',
    '-U',
    'demo_test',
    '-d',
    db,
    '--set',
    'ON_ERROR_STOP=1',
    '-c',
    sql,
  ])
    .toString('utf8')
    .trim();
let started = false;
try {
  capacity('sebelum-sumber');
  const info = JSON.parse(d(['inspect', container]).toString())[0];
  const ports = info.HostConfig.PortBindings?.['5432/tcp'];
  const image = JSON.parse(d(['image', 'inspect', 'postgres:17.9-bookworm']).toString())[0];
  const volume = JSON.parse(d(['volume', 'inspect', container + '-data']).toString())[0];
  if (
    info.Config.Labels['tbpsr.purpose'] !== 'stock-demo-disposable' ||
    info.Config.Labels['tbpsr.review-run'] !== run ||
    info.State.Running ||
    ports?.length !== 1 ||
    ports[0].HostIp !== '127.0.0.1' ||
    info.Image !== image.Id ||
    volume.Labels['tbpsr.review-run'] !== run ||
    volume.Labels['tbpsr.purpose'] !== 'stock-demo-disposable' ||
    !info.Mounts.some(
      (m) =>
        m.Type === 'volume' &&
        m.Name === container + '-data' &&
        m.Destination === '/var/lib/postgresql/data',
    )
  )
    throw new Error('Sumber bukan fixture berhenti yang dimiliki run ini');
  d(['start', container]);
  started = true;
  let ready = false;
  for (let i = 0; i < 30; i++) {
    try {
      if (query(database, 'SELECT 1') === '1') {
        ready = true;
        break;
      }
    } catch {
      /* PostgreSQL mungkin masih memulai setelah container dinyalakan. */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!ready) throw new Error('Sumber pemulihan belum siap');
  const names = query(
    database,
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name",
  ).split('\n');
  if (!names.length || names.some((n) => !/^[a-z_][a-z0-9_]*$/.test(n)))
    throw new Error('Daftar tabel tidak sah');
  const fingerprints = (db) =>
    Object.fromEntries(
      names.map((table) => [
        table,
        hash(
          query(
            db,
            `SELECT to_jsonb(r)::text FROM public.${table} r ORDER BY to_jsonb(r)::text COLLATE "C"`,
          ),
        ),
      ]),
    );
  const before = fingerprints(database);
  capacity('sebelum-backup');
  const backup = d(['exec', container, 'pg_dump', '-U', 'demo_test', '-Fc', database]);
  writeFileSync(join(output, 'database.dump'), backup, { flag: 'wx', mode: 0o600 });
  evidence.backupSha256 = hash(backup);
  capacity('sebelum-restore');
  d(['exec', container, 'createdb', '-U', 'demo_test', '--template=template0', target]);
  d(
    ['exec', '-i', container, 'pg_restore', '-U', 'demo_test', '-d', target, '--exit-on-error'],
    backup,
  );
  const restored = fingerprints(target),
    after = fingerprints(database);
  evidence.tables = names.map((table) => ({
    table,
    sourceSha256: before[table],
    restoredSha256: restored[table],
    sourceUnchanged: before[table] === after[table],
    match: before[table] === restored[table],
  }));
  const objectRoot = realpathSync(join(source, 'objects')),
    targetRoot = join(
      root,
      '.local/demo-stock',
      target.replace('tbpsr_demo_stock_', ''),
      'objects',
    );
  if (
    objectRoot !== resolve(source, 'objects') ||
    lstatSync(join(source, 'objects')).isSymbolicLink()
  )
    throw new Error('Root object sumber tidak sah');
  mkdirSync(targetRoot, { recursive: true });
  for (const company of readdirSync(objectRoot)) {
    if (!/^[a-f0-9-]{36}$/.test(company)) throw new Error('Namespace backup tidak sah');
    const folder = join(objectRoot, company);
    if (lstatSync(folder).isSymbolicLink()) throw new Error('Symlink sumber ditolak');
    for (const file of readdirSync(folder)) {
      if (!/^[a-f0-9-]{36}\.blob$/.test(file)) throw new Error('Object backup tidak sah');
      const path = join(folder, file);
      if (lstatSync(path).isSymbolicLink() || !realpathSync(path).startsWith(objectRoot + sep))
        throw new Error('Batas object berubah');
      const original = hash(readFileSync(path));
      const destination = join(targetRoot, company, file);
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(path, destination, 1);
      const copy = hash(readFileSync(destination));
      evidence.files.push({
        key: company + '/' + file,
        sha256: original,
        match: original === copy,
        sourceUnchanged: original === hash(readFileSync(path)),
      });
    }
  }
  const attachments = JSON.parse(
    query(
      target,
      "SELECT coalesce(json_agg(a),'[]') FROM (SELECT storage_key,sha256,accepted_evidence_json->>'sha256' scan_sha256 FROM attachments WHERE classification='DEMO_INTERNAL') a",
    ),
  );
  evidence.receipts = attachments.map((a) => ({
    key: a.storage_key,
    match: evidence.files.some(
      (f) => f.key === a.storage_key && f.sha256 === a.sha256 && f.sha256 === a.scan_sha256,
    ),
  }));
  evidence.stockReports = JSON.parse(
    query(
      target,
      "SELECT coalesce(json_agg(r),'[]') FROM (SELECT id,report_code,row_count,source_snapshot_json->>'row_count' source_rows,source_snapshot_json->>'sha256' snapshot_sha,output_attachment_id FROM report_jobs WHERE report_code='INVENTORY_STOCK_QUANTITY_V1' AND status='COMPLETED') r",
    ),
  );
  evidence.migrations = Number(query(target, 'SELECT count(*) FROM schema_migrations'));
  if (
    evidence.tables.some((t) => !t.match || !t.sourceUnchanged) ||
    evidence.files.some((f) => !f.match || !f.sourceUnchanged) ||
    evidence.receipts.some((r) => !r.match) ||
    evidence.files.length < 1 ||
    evidence.stockReports.length < 1 ||
    evidence.migrations !== 34 ||
    evidence.stockReports.some((r) => Number(r.row_count) !== Number(r.source_rows))
  )
    throw new Error('Rekonsiliasi hasil pemulihan gagal');
  const password = 'restore-' + crypto.randomUUID();
  d(
    ['exec', '-i', container, 'psql', '-U', 'demo_test', '-d', target, '--set', 'ON_ERROR_STOP=1'],
    Buffer.from("ALTER ROLE demo_test PASSWORD '" + password + "';\n"),
  );
  const active = JSON.parse(d(['inspect', container]).toString())[0];
  const result = spawnSync(process.execPath, ['tools/local-review/verify-stock-restored.mjs'], {
    cwd: root,
    env: {
      ...env,
      DATABASE_URL:
        'postgresql://demo_test:' +
        password +
        '@127.0.0.1:' +
        active.NetworkSettings.Ports['5432/tcp'][0].HostPort +
        '/' +
        target,
      TBPSR_DEMO_STOCK_RUN: target.replace('tbpsr_demo_stock_', ''),
      TBPSR_DEMO_CLAM_VOLUME: 'tbpsr_demo_clamav_20261013t053710z_data',
    },
    windowsHide: true,
    encoding: 'utf8',
    timeout: 60000,
  });
  if (result.status !== 0) throw Error('Unduh/authority target pemulihan belum sah');
  evidence.restoredAccess = JSON.parse(result.stdout.trim());
  if (evidence.restoredAccess.result !== 'PASS') throw Error('Bukti akses hasil pemulihan gagal');
  evidence.result = 'PASS';
} catch (error) {
  evidence.result = 'FAIL';
  evidence.error = error.message;
  console.error(error.message);
} finally {
  if (started) {
    const owned = JSON.parse(d(['inspect', container]).toString())[0];
    if (
      owned.Config.Labels['tbpsr.review-run'] === run &&
      owned.Config.Labels['tbpsr.purpose'] === 'stock-demo-disposable'
    )
      d(['stop', '--time', '5', container]);
  }
  save();
  console.log('Bukti pemulihan: ' + join(output, 'evidence.json'));
}
if (evidence.result !== 'PASS') process.exitCode = 1;
