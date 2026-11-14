import { readFile, writeFile, unlink, mkdir } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = dirname(fileURLToPath(import.meta.url));
const root = resolve(folder, '../..');
const negativeOnly = process.argv[2] === '--negative';
const foundationOnly = process.argv[2] === '--foundation';
const independentOnly = process.argv[2] === '--independent';
const remainingOnly = process.argv[2] === '--remaining';
if (
  process.argv.length !==
    (negativeOnly || foundationOnly || independentOnly || remainingOnly ? 3 : 2) ||
  resolve(process.cwd()) !== root
)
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
source = source.replaceAll(
  target,
  'apps/api/test/security/sales-file.postgres.integration.test.ts',
);
if (source.split('const evidence = {').length - 1 !== 1)
  throw Error('Pemetaan bukti runner berubah.');
source = source.replace(
  'const evidence = {',
  "const evidence = {\n  salesFileOverlay: 'ATT_SALES_DEMO_01_NATIVE',",
);
source = source.replace(
  'const testEnv = {',
  "const testEnv = {\n    TBPSR_DEMO_CLAM_VOLUME: 'tbpsr_demo_clamav_20261013t053710z_data',",
);
source = source.replace(
  "'--reporter=json',",
  "'--execArgv=--expose-gc',\n      '--reporter=json',",
);
if (negativeOnly)
  source = source.replace(
    "'--reporter=json',",
    "'--testNamePattern=wrong type/size|unavailable/rejected scanner boundary',\n      '--reporter=json',",
  );
if (foundationOnly)
  source = source.replace(
    "'--reporter=json',",
    "'--testNamePattern=intake rollback|queued stale|cancel interrupted',\n      '--reporter=json',",
  );
if (independentOnly)
  source = source.replace(
    "'--reporter=json',",
    "'--testNamePattern=required/unique file|default file runtime|receipt replay after parent',\n      '--reporter=json',",
  );
if (remainingOnly)
  source = source.replace(
    "'--reporter=json',",
    "'--testNamePattern=CTL-04/05 PNG nyata|SB-04 snapshot|accepted wrong parent|revoked permission|file tamper|HTTP produksi',\n      '--reporter=json',",
  );
const temporary = join(folder, '.sales-files-' + randomUUID() + '.mjs');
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
    join(root, '.local/sales-files-overlay-' + run + '.json'),
    JSON.stringify(audit, null, 2) + '\n',
  );
}
