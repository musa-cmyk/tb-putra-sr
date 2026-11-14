import { readFile, writeFile, unlink, mkdir } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = dirname(fileURLToPath(import.meta.url));
const root = resolve(folder, '../..');
const positiveOnly = process.argv[2] === '--positive-only';
const errorsOnly = process.argv[2] === '--errors-only';
const forbiddenOnly = process.argv[2] === '--forbidden-only';
const negativeOnly = process.argv[2] === '--negative-only' || errorsOnly || forbiddenOnly;
if (
  process.argv.length !== (positiveOnly || negativeOnly ? 3 : 2) ||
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
  'apps/api/test/security/sales-limit-ui.browser.integration.test.ts',
);
if (source.split('const evidence = {').length - 1 !== 1)
  throw Error('Pemetaan bukti runner berubah.');
source = source.replace(
  'const evidence = {',
  "const evidence = {\n  salesLimitUiBrowserOverlay: 'SALES_LIMIT_UI_BROWSER',",
);
if (positiveOnly || negativeOnly) {
  if (source.split('LOCAL024_DOCKER: docker,').length !== 2)
    throw Error('Pemetaan selection berubah.');
  source = source.replace(
    'LOCAL024_DOCKER: docker,',
    `LOCAL024_DOCKER: docker,\n      LOCAL024_LIMIT_UI_BROWSER_FOCUS: '${positiveOnly ? 'positive' : forbiddenOnly ? 'forbidden' : errorsOnly ? 'errors' : 'negative'}',`,
  );
}
const temporary = join(folder, '.sales-limit-ui-browser-' + randomUUID() + '.mjs');
const run = new Date().toISOString().replace(/\D/g, '') + '_' + randomUUID();
const audit = {
  selection: positiveOnly
    ? 'POSITIVE_LIMIT_BROWSER_ONLY'
    : forbiddenOnly
      ? 'CASHIER_FORBIDDEN_ONLY'
      : errorsOnly
        ? 'ERRORS_BROWSER_ONLY'
        : negativeOnly
          ? 'NEGATIVE_BROWSER_ONLY'
          : 'ALL',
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
    join(root, '.local/sales-limit-ui-browser-overlay-' + run + '.json'),
    JSON.stringify(audit, null, 2) + '\n',
  );
}
