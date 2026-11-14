import { readFile, writeFile, unlink, mkdir } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = dirname(fileURLToPath(import.meta.url));
const root = resolve(folder, '../..');
const queueOnly = process.argv[2] === '--queue-only';
const downloadReview = process.argv[2]?.startsWith('--download-review=');
const resumeRun = /^--(?:resume|download-review)=(\d{17}_[a-f0-9]{6})$/.exec(
  process.argv[2] ?? '',
)?.[1];
let resumePhases = ['scan', 'review'];
if (resumeRun) {
  const completedReview = await readFile(
    join(root, '.local/local024-native', resumeRun, 'sales-file-browser-review-proof.json'),
    'utf8',
  )
    .then(JSON.parse)
    .catch(() => null);
  if (completedReview?.result === 'PASS' && !downloadReview)
    throw Error('Review harga sudah PASS; tidak diulang. Gunakan bukti tersimpan.');
  const scanned = await readFile(
    join(root, '.local/local024-native', resumeRun, 'sales-file-scanned-phase.json'),
    'utf8',
  )
    .then(JSON.parse)
    .catch(() => null);
  if (
    scanned?.run === resumeRun &&
    scanned.result === 'PASS' &&
    scanned.accepted?.status === 'CLEAN'
  )
    resumePhases = [downloadReview ? 'download-review' : 'review'];
  else if (downloadReview) throw Error('Review unduhan memerlukan checkpoint CLEAN yang sah.');
}
if (process.argv.length !== (queueOnly || resumeRun ? 3 : 2) || resolve(process.cwd()) !== root)
  throw Error('Jalankan dari root checkout; tidak menerima target eksternal.');
const hash = (value) => createHash('sha256').update(value).digest('hex');
const bytes = await readFile(join(folder, 'verify-sales-draft.mjs'));
const manifest = JSON.parse(
  await readFile(
    join(root, 'evidence/local-completion/LOCAL024_CHANGE_MANIFEST_2026-10-15.json'),
    'utf8',
  ),
);
const expected = manifest.candidates.find(
  (file) => file.path === 'tools/local-review/verify-sales-draft.mjs',
)?.sha256;
if (!expected || hash(bytes) !== expected)
  throw Error('Runner terlindungi berubah; perlu koordinasi.');
let source = bytes.toString('utf8');
const target = 'apps/api/test/security/sales-draft.postgres.integration.test.ts';
if (source.split(target).length - 1 !== 2) throw Error('Pemetaan tes runner berubah.');
source = source.replaceAll(target, 'apps/api/test/security/sales-file.browser.integration.test.ts');
if (source.split('const evidence = {').length - 1 !== 1)
  throw Error('Pemetaan bukti runner berubah.');
source = source.replace(
  'const evidence = {',
  "const evidence = {\n  salesFileOverlay: 'ATT_SALES_DEMO_01_BROWSER',",
);
source = source.replace(
  'const testEnv = {',
  "const testEnv = {\n    TBPSR_DEMO_CLAM_VOLUME: 'tbpsr_demo_clamav_20261013t053710z_data',",
);
source = source.replace(
  "'--reporter=json',",
  "'--execArgv=--expose-gc',\n      '--reporter=json',",
);
if (queueOnly)
  source = source.replace('const testEnv = {', "const testEnv = {\n ATT_SALES_QUEUE_ONLY: 'true',");
if (!queueOnly) {
  const begin = source.indexOf('  const child = spawn(');
  const end = source.indexOf("  capacity('setelah-native', 0);", begin);
  if (begin < 0 || end < 0) throw Error('Batas fase runner berubah.');
  source =
    source.slice(0, begin) +
    `
  evidence.browserPhases = [];
  for (const phase of ${JSON.stringify(resumeRun ? resumePhases : ['upload', 'scan', 'review'])}) {
    capacity('sebelum-' + phase, 1);
    const phaseFile = 'apps/api/test/security/sales-file.browser.integration.test.ts';
    const args = phase === 'scan' ? ['--expose-gc','--import','tsx',join(root,'apps/api/test/helpers/sales-file-scan-worker.ts')] : [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--no-file-parallelism', '--execArgv=--expose-gc', phaseFile, '--reporter=json', '--reporter=default', '--outputFile=' + join(output, 'tests-' + phase + '.json')];
    const child = spawn(process.execPath, args, {cwd:root,env:{...testEnv,ATT_SALES_PHASE:phase,TSX_TSCONFIG_PATH:join(root,'tsconfig.base.json')},windowsHide:true,stdio:['ignore','pipe','pipe']});
    let logs = '';
    child.stdout.on('data', value => { logs += value; });
    child.stderr.on('data', value => { logs += value; });
    const monitor = setInterval(() => { try { capacity(phase + '-aktif', 0); } catch { evidence.capacityStopped = true; child.kill(); } }, 10000);
    const code = await new Promise((done, reject) => {child.once('error', reject); child.once('exit', done);});
    clearInterval(monitor);
    writeFileSync(join(output, 'test-output-' + phase + '.txt'), logs.replaceAll(password, '[REDACTED]'));
    evidence.browserPhases.push({phase,exitCode:code});
    evidence.exitCode = code;
    save();
    if (code !== 0 || evidence.capacityStopped) throw Error('Fase ' + phase + ' belum lulus; lihat bukti lokal.');
  }
` +
    source.slice(end);
}
if (resumeRun) {
  const previous = JSON.parse(
    await readFile(join(root, '.local/local024-native', resumeRun, 'runner.json'), 'utf8'),
  );
  const uploaded = JSON.parse(
    await readFile(
      join(root, '.local/local024-native', resumeRun, 'sales-file-uploaded-phase.json'),
      'utf8',
    ),
  );
  if (
    previous.run !== resumeRun ||
    previous.stopped !== true ||
    previous.salesFileOverlay !== 'ATT_SALES_DEMO_01_BROWSER' ||
    uploaded.run !== resumeRun
  )
    throw Error('Checkpoint bukan kampanye browser ATT yang sudah berhenti.');
  const stamp = new Date().toISOString().replace(/\D/g, '');
  source = source.replace(
    'ATT_SALES_PHASE:phase,',
    'ATT_SALES_PHASE:phase,ATT_SALES_ATTEMPT:' + JSON.stringify(stamp) + ',',
  );
  source = source.replace(
    /const run = new Date\(\)\.toISOString\(\)\.replace\([^\n]+\n/,
    'const run = ' + JSON.stringify(resumeRun) + ';\n',
  );
  source = source.replace(
    "join(output, 'runner.json')",
    "join(output, 'runner-resume-" + stamp + ".json')",
  );
  source = source.replace(
    "'tests-' + phase + '.json'",
    "'tests-' + phase + '-resume-" + stamp + ".json'",
  );
  source = source.replace(
    "'test-output-' + phase + '.txt'",
    "'test-output-' + phase + '-resume-" + stamp + ".txt'",
  );
  const begin = source.indexOf("  d([\n    'volume',");
  const end = source.indexOf("  const info = JSON.parse(d(['inspect', name]))[0];", begin);
  if (begin < 0 || end < 0) throw Error('Batas start runner berubah.');
  source =
    source.slice(0, begin) +
    `
  const owned = JSON.parse(d(['inspect',name]))[0];
  const binding = owned.HostConfig.PortBindings['5432/tcp'];
  if (owned.State.Running || owned.Config.Labels['tbpsr.purpose'] !== purpose || owned.Config.Labels['tbpsr.review-run'] !== run || owned.Image !== image.Id || owned.Mounts.length !== 1 || owned.Mounts[0].Type !== 'volume' || owned.Mounts[0].Name !== volume || binding.length !== 1 || binding[0].HostIp !== '127.0.0.1') throw Error('Ownership resume tidak cocok atau layanan sedang dipakai.');
  const volumeInfo = JSON.parse(d(['volume','inspect',volume]))[0];
  if (volumeInfo.Labels['tbpsr.purpose'] !== purpose || volumeInfo.Labels['tbpsr.review-run'] !== run) throw Error('Volume resume tidak cocok.');
  const password = randomBytes(24).toString('hex');
  d(['start',name]);
  created = true;
` +
    source.slice(end);
  const markerBegin = source.indexOf("  d(['exec', '-i', name, 'psql'");
  const markerEnd = source.indexOf("  capacity('pg-siap-sebelum-native', 1);", markerBegin);
  if (markerBegin < 0 || markerEnd < 0) throw Error('Batas validasi database berubah.');
  source =
    source.slice(0, markerBegin) +
    `
  const marker = JSON.parse(d(['exec',name,'psql','-U','demo_test','-d',database,'-tA','-v','ON_ERROR_STOP=1','-c',"SELECT shobj_description(oid,'pg_database') FROM pg_database WHERE datname=current_database()"]));
  if (marker?.purpose !== purpose || marker?.run !== run) throw Error('Database resume bukan milik fixture ini.');
  // Rotasi hanya password koneksi acak role PostgreSQL sintetis milik kampanye.
  // Tidak membaca password lama, tidak mengubah user aplikasi/grant atau UAT.
  d(['exec','-i',name,'psql','-U','demo_test','-d',database,'-v','ON_ERROR_STOP=1'],{input:"ALTER ROLE demo_test PASSWORD '"+password+"';"});
` +
    source.slice(markerEnd);
}
const temporary = join(folder, '.sales-files-browser-' + randomUUID() + '.mjs');
const run = new Date().toISOString().replace(/\D/g, '') + '_' + randomUUID();
const audit = {
  sourceSha256: hash(bytes),
  overlaySha256: hash(source),
  guardUnchanged: true,
  onlyTestSelectionAndEvidenceMarkerChanged: false,
  fixedFixtureEnvironmentOverlay: true,
  exitCode: null,
};
let created = false;
await mkdir(join(root, '.local'), { recursive: true });
try {
  await writeFile(temporary, source, { flag: 'wx' });
  created = true;
  const child = spawn(process.execPath, [temporary, 'writer'], {
    cwd: root,
    windowsHide: true,
    stdio: 'inherit',
  });
  audit.exitCode = await new Promise((done, reject) => {
    child.once('error', reject);
    child.once('exit', done);
  });
  if (audit.exitCode !== 0) process.exitCode = 1;
} finally {
  if (created) await unlink(temporary);
  await writeFile(
    join(root, '.local/sales-files-browser-overlay-' + run + '.json'),
    JSON.stringify(audit, null, 2) + '\n',
  );
}
