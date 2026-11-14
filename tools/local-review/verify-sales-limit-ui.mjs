import { readFile, writeFile, unlink, mkdir } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = dirname(fileURLToPath(import.meta.url));
const root = resolve(folder, '../..');
const readOnly = process.argv[2] === '--read-only';
const repairOnly = process.argv[2] === '--repair-only';
if (process.argv.length !== (readOnly || repairOnly ? 3 : 2) || resolve(process.cwd()) !== root)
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
  'apps/api/test/security/sales-limit-ui.postgres.integration.test.ts',
);
if (source.split('const evidence = {').length - 1 !== 1)
  throw Error('Pemetaan bukti runner berubah.');
source = source.replace(
  'const evidence = {',
  "const evidence = {\n  salesLimitUiOverlay: 'SALES_LIMIT_UI_READ',",
);
const temporary = join(folder, '.sales-limit-ui-' + randomUUID() + '.mjs');
if (readOnly || repairOnly) {
  const needle = /join\(root, 'node_modules\/vitest\/vitest\.mjs'\),\r?\n {6}'run',/g;
  if ([...source.matchAll(needle)].length !== 1) throw Error('Pemetaan argumen Vitest berubah.');
  source = source.replace(
    needle,
    (match) => match + `\n      '--testNamePattern=LIM-UI-0${repairOnly ? '[247]' : '[1-7]'} ',`,
  );
}
const run = new Date().toISOString().replace(/\D/g, '') + '_' + randomUUID();
const audit = {
  selection: repairOnly ? 'REPAIRED_SCOPE_PAGINATION_HTTP_ONLY' : readOnly ? 'READ_ONLY' : 'ALL',
  sourceSha256: hash(bytes),
  overlaySha256: hash(source),
  guardUnchanged: true,
  onlyTestSelectionAndEvidenceMarkerChanged: true,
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
    join(root, '.local/sales-limit-ui-overlay-' + run + '.json'),
    JSON.stringify(audit, null, 2) + '\n',
  );
}
