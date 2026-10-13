import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnvironment, browserEnvironment } from './verify-local.mjs';
import { hashPassword } from '../../packages/security/dist/index.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const run = process.argv[2];
const replayMode = process.argv[3] === '--replay';
assert(process.argv.length === (replayMode ? 4 : 3), 'Argumen kelanjutan tidak sah');
assert(/^\d{17}_[a-f0-9]{6}$/.test(run ?? ''), 'Run sintetis eksplisit diperlukan');
const source = join(root, '.local/demo-import', run),
  container = 'tbpsr-demo-import-' + run;
const database = 'tbpsr_demo_import_' + run,
  volume = container + '-data';
const stamp = new Date().toISOString().replace(/[^0-9]/g, '');
const output = join(source, (replayMode ? 'report-replay-' : 'report-resume-') + stamp);
const env = cleanEnvironment();
const docker =
  process.platform === 'win32'
    ? join(env.LOCALAPPDATA ?? env.LocalAppData, 'Programs/DockerDesktop/resources/bin/docker.exe')
    : 'docker';
const prefix = process.platform === 'win32' ? ['--context', 'desktop-linux'] : [];
const previous = JSON.parse(readFileSync(join(source, 'evidence.json'), 'utf8'));
assert(
  previous.run === run &&
    previous.database === database &&
    previous.container === container &&
    previous.purpose === 'demo-import-disposable',
  'Identitas checkpoint berbeda',
);
mkdirSync(output, { recursive: true });
const evidence = { run, output, result: 'RUNNING', resources: [], sourceRetained: true };
const save = () => writeFileSync(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2));
function d(args, input) {
  const r = spawnSync(docker, [...prefix, ...args], {
    env,
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024,
    ...(input ? { input } : {}),
  });
  if (r.status !== 0) throw new Error('Operasi fixture gagal: ' + args[0]);
  return r.stdout.trim();
}
const query = (sql) =>
  d(
    [
      'exec',
      '-i',
      container,
      'psql',
      '-X',
      '-A',
      '-t',
      '-U',
      'demo_test',
      '-d',
      database,
      '--set',
      'ON_ERROR_STOP=1',
    ],
    sql,
  );
const json = (sql) => JSON.parse(query(sql));
const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const hash = (value) => createHash('sha256').update(value).digest('hex');
function capacity(phase) {
  if (process.platform !== 'win32') return;
  const r = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop'; $o=Get-CimInstance Win32_OperatingSystem; $c=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='C:'\"; $d=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='D:'\"; @{ram=[long]$o.FreePhysicalMemory*1024;freeC=[long]$c.FreeSpace;freeD=[long]$d.FreeSpace}|ConvertTo-Json -Compress",
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 },
  );
  assert.equal(r.status, 0, 'Kapasitas belum dapat diverifikasi');
  const v = JSON.parse(r.stdout),
    G = 1024 ** 3;
  evidence.resources.push({
    phase,
    at: new Date().toISOString(),
    ...v,
    originalC: 23016873984,
    originalD: 19466752000,
    userRecoveryC: 4127875072,
    growthC: Math.max(0, 27144749056 - v.freeC),
    growthD: Math.max(0, 19466752000 - v.freeD),
  });
  save();
  assert(
    v.ram >= 6 * G &&
      v.freeC >= 12 * G &&
      v.freeD >= 10 * G &&
      27144749056 - v.freeC <= 5 * G &&
      19466752000 - v.freeD <= 6 * G,
    'Kapasitas di bawah guard',
  );
}
let started = false,
  oldPasswords = [],
  oldSessions = [],
  authChanged = false,
  before,
  tableNames,
  sourceFile,
  replay,
  scannerIdsBefore;
const retainedRows = {};
const mutable = new Set([
  'users',
  'user_sessions',
  'refresh_tokens',
  'refresh_token_families',
  'report_jobs',
  'attachments',
  'audit_logs',
  'outbox_events',
  'idempotency_keys',
]);
if (replayMode) mutable.delete('report_jobs');
function fingerprints() {
  const sql = tableNames
    .filter((n) => !mutable.has(n))
    .map(
      (n) =>
        `SELECT '${n}' AS name, count(*) AS count, encode(sha256(convert_to(COALESCE(string_agg(to_jsonb(r)::text,E'\n' ORDER BY to_jsonb(r)::text COLLATE "C"),''),'UTF8')),'hex') AS sha256 FROM public.${n} r`,
    )
    .join(' UNION ALL ');
  return json(`SELECT jsonb_agg(t ORDER BY name) FROM (${sql}) t;`);
}
function userIdentity() {
  return query(
    "SELECT encode(sha256(convert_to(COALESCE(string_agg((to_jsonb(u)-ARRAY['password_hash','version_no','last_login_at','updated_at'])::text,E'\n' ORDER BY id),''),'UTF8')),'hex') FROM users u;",
  );
}
function retainedHash(table, ids) {
  assert(['attachments', 'audit_logs', 'outbox_events', 'idempotency_keys'].includes(table));
  assert(ids.every((id) => /^[a-f0-9-]{36}$/.test(id)));
  if (!ids.length) return hash('');
  return query(
    `SELECT encode(sha256(convert_to(COALESCE(string_agg(to_jsonb(r)::text,E'\n' ORDER BY id),''),'UTF8')),'hex') FROM ${table} r WHERE id IN (${ids.map(quote).join(',')});`,
  );
}
try {
  capacity('sebelum-mulai-checkpoint');
  const info = JSON.parse(d(['inspect', container]))[0];
  const image = JSON.parse(d(['image', 'inspect', 'postgres:17.9-bookworm']))[0];
  const vol = JSON.parse(d(['volume', 'inspect', volume]))[0];
  assert(
    !info.State.Running &&
      info.Config.Labels['tbpsr.review-run'] === run &&
      info.Config.Labels['tbpsr.purpose'] === 'demo-import-disposable' &&
      info.Image === image.Id,
    'Container bukan checkpoint berhenti',
  );
  assert(
    vol.Labels['tbpsr.review-run'] === run &&
      vol.Labels['tbpsr.purpose'] === 'demo-import-disposable',
    'Volume tidak cocok',
  );
  assert(
    info.Mounts.some(
      (m) =>
        m.Type === 'volume' && m.Name === volume && m.Destination === '/var/lib/postgresql/data',
    ),
    'Mount tidak cocok',
  );
  const bindings = info.HostConfig.PortBindings['5432/tcp'];
  assert(bindings.length === 1 && bindings[0].HostIp === '127.0.0.1', 'Bind bukan loopback');
  // Hanya password database fixture hasil runner sendiri; tidak dicetak/disimpan.
  const dbPassword = info.Config.Env.find((x) => x.startsWith('POSTGRES_PASSWORD='))?.slice(
    'POSTGRES_PASSWORD='.length,
  );
  assert(/^[a-f0-9]{48}$/.test(dbPassword ?? ''), 'Password fixture tidak cocok');
  d(['start', container]);
  started = true;
  let ready = false;
  for (let i = 0; i < 30; i++) {
    try {
      if (query('SELECT 1;') === '1') {
        ready = true;
        break;
      }
    } catch {
      /* menunggu fixture */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  assert(ready, 'Checkpoint PostgreSQL belum siap');
  const live = JSON.parse(d(['inspect', container]))[0];
  const port = live.NetworkSettings.Ports['5432/tcp'][0].HostPort;
  assert.equal(live.NetworkSettings.Ports['5432/tcp'][0].HostIp, '127.0.0.1');
  capacity('checkpoint-siap');
  assert.equal(
    query('SELECT count(*) FROM report_jobs;'),
    replayMode ? '1' : '0',
    'Jumlah laporan checkpoint tidak cocok; hentikan agar tidak mengulang',
  );
  assert.equal(query("SELECT count(*) FROM migration_batches WHERE status='VALIDATING';"), '0');
  const batch = json('SELECT to_jsonb(b) FROM migration_batches b;');
  assert(
    batch.id === '7e6380ac-4b05-48d8-8d8a-36ea8b8af4f5' &&
      batch.status === 'RECONCILED' &&
      batch.version_no === 11 &&
      batch.reconciliation_json.result === 'MATCH',
    'Batch berbeda dari screenshot/checkpoint',
  );
  if (replayMode) {
    replay = json(
      `SELECT jsonb_build_object('jobId',j.id,'attachmentId',j.output_attachment_id,'key',i.key_value,'requestHash',i.request_hash,'parameters',j.parameters_json,'snapshotHash',j.source_snapshot_json->>'sha256') FROM report_jobs j JOIN idempotency_keys i ON i.resource_type='report_job' AND i.resource_id=j.id AND i.company_id=j.company_id AND i.scope='MIG.DEMO.REPORT' JOIN attachments a ON a.id=j.output_attachment_id AND a.company_id=j.company_id WHERE j.status='COMPLETED' AND j.company_id=${quote(batch.company_id)} AND j.requested_by=${quote(batch.created_by)} AND i.created_by=${quote(batch.created_by)} AND j.parameters_json->>'batch_id'=${quote(batch.id)} AND i.expires_at>now()+interval '5 minutes' AND i.response_code=202 AND i.response_json->>'id'=j.id::text AND a.accepted_evidence_json->>'result'='CLEAN' AND a.accepted_evidence_json->>'provider'='ClamAV' AND a.sha256=j.source_snapshot_json->>'sha256' AND a.sha256=a.accepted_evidence_json->>'sha256';`,
    );
    assert(
      replay && /^[a-f0-9-]{36}$/.test(replay.jobId) && /^[a-f0-9]{64}$/.test(replay.requestHash),
      'Job/replay belum sah',
    );
    assert(
      replay.parameters.expected_version === batch.version_no &&
        replay.parameters.definition_version === 1,
    );
    scannerIdsBefore = d([
      'ps',
      '-aq',
      '--filter',
      'label=tbpsr.review-run=' + run,
      '--filter',
      'label=tbpsr.purpose=demo-scanner',
    ])
      .split(/\s+/)
      .filter(Boolean)
      .sort();
    evidence.replay = {
      jobId: replay.jobId,
      attachmentId: replay.attachmentId,
      requestHash: replay.requestHash,
      keySha256: hash(replay.key),
      snapshotHash: replay.snapshotHash,
    };
    evidence.scannerIdsBefore = scannerIdsBefore;
    evidence.attachmentCountBefore = query('SELECT count(*) FROM attachments;');
    evidence.migrationEventsBefore = query(
      "SELECT jsonb_build_object('audit',(SELECT count(*) FROM audit_logs WHERE action LIKE 'migration.%'),'outbox',(SELECT count(*) FROM outbox_events WHERE event_type LIKE 'migration.%'));",
    );
  }
  const checker = query(
    `SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id=ur.role_id AND r.company_id=ur.company_id WHERE r.code='DEMO_CHECKER' AND r.company_id=${quote(batch.company_id)};`,
  );
  assert(
    /^[a-f0-9-]{36}$/.test(checker) && checker !== batch.created_by,
    'Pemeriksa tidak independen',
  );
  tableNames = query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name;",
  ).split('\n');
  assert(tableNames.every((n) => /^[a-z][a-z0-9_]*$/.test(n)));
  before = fingerprints();
  evidence.before = before;
  evidence.userIdentityBefore = userIdentity();
  for (const table of ['attachments', 'audit_logs', 'outbox_events', 'idempotency_keys']) {
    const ids = json(`SELECT COALESCE(jsonb_agg(id),'[]'::jsonb) FROM ${table};`);
    retainedRows[table] = { ids, sha256: retainedHash(table, ids) };
  }
  evidence.existingRowsBefore = retainedRows;
  const file = json(
    `SELECT jsonb_build_object('storage_key',storage_key,'sha256',sha256,'byte_size',byte_size,'scan_status',scan_status) FROM migration_files WHERE id=${quote(batch.file_id)};`,
  );
  assert.equal(file.scan_status, 'CLEAN');
  assert(/^[a-f0-9-]{36}\/[a-f0-9-]{36}\.blob$/.test(file.storage_key));
  sourceFile = { path: join(source, 'objects', file.storage_key), sha256: file.sha256 };
  assert.equal(hash(readFileSync(sourceFile.path)), file.sha256);
  evidence.sourceFileHash = file.sha256;
  oldPasswords = json(
    `SELECT jsonb_agg(jsonb_build_object('id',id,'hash',password_hash)) FROM users WHERE company_id=${quote(batch.company_id)} AND id IN (${quote(batch.created_by)},${quote(checker)});`,
  );
  assert.equal(oldPasswords.length, 2);
  oldSessions = json("SELECT COALESCE(jsonb_agg(id),'[]'::jsonb) FROM user_sessions;");
  const hostname = query(
    `SELECT hostname FROM company_hostnames WHERE company_id=${quote(batch.company_id)} AND site_type='OPERATIONS' AND verification_status='VERIFIED';`,
  );
  assert(/^site-approval-[a-f0-9-]{36}\.localhost$/.test(hostname));
  const probe = createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const webPort = probe.address().port;
  await new Promise((r) => probe.close(r));
  const password = 'Data-contoh-' + randomUUID(),
    pepper = 'isolated-customer-fixture-only';
  const passwordHash = await hashPassword(password, pepper, 'test');
  query(
    `UPDATE users SET password_hash=${quote(passwordHash)},version_no=version_no+1 WHERE company_id=${quote(batch.company_id)} AND id IN (${quote(batch.created_by)},${quote(checker)});`,
  );
  authChanged = true;
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const fixture = {
    reportOnlyBatch: batch.id,
    ...(replayMode ? { replay } : {}),
    port: webPort,
    origin: `http://${hostname}:${webPort}`,
    password,
    maker: batch.created_by,
    checker,
    source: '',
    apiEnvironment: {
      JWT_ISSUER: 'https://api.test',
      JWT_AUDIENCE: 'tbpsr-test',
      JWT_PRIVATE_KEY_PEM: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      JWT_PUBLIC_KEY_PEM: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      TOKEN_HMAC_KEY_ID: 'test',
      TOKEN_HMAC_KEY_BASE64: Buffer.alloc(32, 1).toString('base64'),
      ENCRYPTION_KEY_ID: 'test',
      ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 2).toString('base64'),
      PASSWORD_PEPPER_ID: 'test',
      PASSWORD_PEPPER: pepper,
    },
  };
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', 'apps/api/test/helpers/migration-demo-browser.cli.ts', 'browser'],
    {
      cwd: root,
      env: {
        ...env,
        ...browserEnvironment(env),
        TSX_TSCONFIG_PATH: join(root, 'tsconfig.base.json'),
        DATABASE_URL: `postgresql://demo_test:${dbPassword}@127.0.0.1:${port}/${database}`,
        TBPSR_DEMO_IMPORT_RUN: run,
        TBPSR_DEMO_CLAM_VOLUME: 'tbpsr_demo_clamav_20261013t053710z_data',
        LOCAL_REVIEW_DOCKER: docker,
        TBPSR_DEMO_BROWSER: 'true',
        TBPSR_DEMO_OUTPUT: output,
        ...(replayMode ? { TBPSR_DEMO_FORBID_SCAN: 'true' } : {}),
      },
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    },
  );
  child.on('message', (message) => {
    if (message.type === 'result') {
      evidence.browser = message;
      save();
    }
  });
  child.send({ type: 'fixture', fixture });
  const timeout = setTimeout(() => {
    evidence.timeout = true;
    if (process.platform === 'win32' && child.pid && child.exitCode === null)
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 15000,
      });
    else child.kill();
  }, 240000);
  let code;
  try {
    code = await new Promise((done, reject) => {
      child.once('error', reject);
      child.once('exit', done);
    });
  } finally {
    clearTimeout(timeout);
  }
  assert(code === 0 && evidence.browser?.result === 'PASS', 'Gate browser CSV belum lulus');
  const report = JSON.parse(readFileSync(join(output, 'report-browser.json'), 'utf8'));
  assert(/^[a-f0-9-]{36}$/.test(report.jobId));
  if (replayMode)
    assert(
      report.jobId === replay.jobId && report.attachmentId === replay.attachmentId,
      'Replay mengembalikan job/file berbeda',
    );
  const chain = json(
    `SELECT jsonb_build_object('job',j.id,'batch',j.parameters_json->>'batch_id','status',j.status,'file',a.id,'owner_type',a.owning_type,'owner_id',a.owning_id,'snapshot_sha256',j.source_snapshot_json->>'sha256','file_sha256',a.sha256,'scan_sha256',a.accepted_evidence_json->>'sha256','scan_result',a.accepted_evidence_json->>'result','provider',a.accepted_evidence_json->>'provider','byte_size',a.byte_size) FROM report_jobs j JOIN attachments a ON a.id=j.output_attachment_id AND a.company_id=j.company_id WHERE j.id=${quote(report.jobId)};`,
  );
  assert(
    chain.batch === batch.id &&
      chain.status === 'COMPLETED' &&
      chain.file === report.attachmentId &&
      chain.owner_type === 'report_job' &&
      chain.owner_id === chain.job &&
      chain.provider === 'ClamAV' &&
      chain.scan_result === 'CLEAN',
  );
  for (const k of ['snapshot_sha256', 'file_sha256', 'scan_sha256'])
    assert.equal(chain[k], report.downloadSha256);
  assert.equal(Number(chain.byte_size), report.byteSize);
  evidence.chain = chain;
  evidence.downloadSha256 = report.downloadSha256;
  evidence.result = 'PASS';
} catch (error) {
  evidence.result = 'FAIL';
  evidence.error =
    error instanceof assert.AssertionError
      ? error.message
      : 'Kelanjutan laporan gagal; periksa lokasi diagnostik';
  evidence.locations = error.stack
    ?.split('\n')
    .filter((x) => /^\s+at /.test(x))
    .slice(0, 4);
} finally {
  if (started) {
    try {
      if (authChanged) {
        for (const user of oldPasswords)
          query(
            `UPDATE users SET password_hash=${quote(user.hash)},version_no=version_no+1 WHERE id=${quote(user.id)};`,
          );
        query(
          `UPDATE user_sessions SET status='REVOKED',revoked_at=now(),revocation_reason='TEST_COMPLETED',version_no=version_no+1 WHERE status='ACTIVE' AND id NOT IN (${oldSessions.map(quote).join(',')});`,
        );
        evidence.temporaryPasswordsRestored = true;
        assert.equal(
          query(
            `SELECT count(*) FROM user_sessions WHERE status='ACTIVE' AND id NOT IN (${oldSessions.map(quote).join(',')});`,
          ),
          '0',
        );
        evidence.newActiveSessions = 0;
      }
      if (before) {
        evidence.after = fingerprints();
        assert.deepEqual(evidence.after, before, 'Fingerprint data di luar laporan berubah');
        assert.equal(
          userIdentity(),
          evidence.userIdentityBefore,
          'Identitas/otoritas pengguna berubah',
        );
        assert.equal(hash(readFileSync(sourceFile.path)), sourceFile.sha256);
        evidence.fingerprintMatch = true;
        for (const [table, snapshot] of Object.entries(retainedRows))
          assert.equal(
            retainedHash(table, snapshot.ids),
            snapshot.sha256,
            'Bukti lama berubah: ' + table,
          );
        evidence.existingRowsUnchanged = true;
        if (replayMode && replay) {
          assert.equal(query('SELECT count(*) FROM report_jobs;'), '1');
          assert.equal(query('SELECT count(*) FROM attachments;'), evidence.attachmentCountBefore);
          assert.equal(
            query(
              "SELECT jsonb_build_object('audit',(SELECT count(*) FROM audit_logs WHERE action LIKE 'migration.%'),'outbox',(SELECT count(*) FROM outbox_events WHERE event_type LIKE 'migration.%'));",
            ),
            evidence.migrationEventsBefore,
          );
          const scannerIdsAfter = d([
            'ps',
            '-aq',
            '--filter',
            'label=tbpsr.review-run=' + run,
            '--filter',
            'label=tbpsr.purpose=demo-scanner',
          ])
            .split(/\s+/)
            .filter(Boolean)
            .sort();
          assert.deepEqual(scannerIdsAfter, scannerIdsBefore);
          assert(!existsSync(join(output, 'scan-forbidden.json')), 'Replay mencoba memanggil scan');
          evidence.noNewReportFileScanOrMigrationEvent = true;
        }
      }
    } catch (error) {
      evidence.result = 'FAIL';
      evidence.finalizationError =
        error instanceof assert.AssertionError ? error.message : 'Verifikasi akhir fixture gagal';
    }
    const scanners = d([
      'ps',
      '-q',
      '--filter',
      'label=tbpsr.review-run=' + run,
      '--filter',
      'label=tbpsr.purpose=demo-scanner',
    ])
      .split(/\s+/)
      .filter(Boolean);
    for (const id of scanners) d(['stop', '--time', '5', id]);
    d(['stop', '--time', '5', container]);
    evidence.ownContainerStopped = true;
  }
  if (existsSync(join(output, 'scan-capacity.jsonl')))
    evidence.scanCapacity = readFileSync(join(output, 'scan-capacity.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map(JSON.parse);
  save();
  console.log('Bukti: ' + join(output, 'evidence.json'));
}
if (evidence.result !== 'PASS') process.exitCode = 1;
