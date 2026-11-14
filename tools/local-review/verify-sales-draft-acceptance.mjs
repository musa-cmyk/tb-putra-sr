import { readFile, writeFile, unlink, mkdir } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Adapter tahap tes: pertahankan byte runner precision/WIP sebelumnya.
// Salinan sementara berada di folder runner asal agar import/root/guard tetap identik.
const folder = dirname(fileURLToPath(import.meta.url));
const root = resolve(folder, '../..');
const phase = process.argv[2];
if (
  !['native', 'native-guard', 'browser', 'browser-stock', 'browser-lines'].includes(phase) ||
  process.argv.length !== 3 ||
  resolve(process.cwd()) !== root
)
  throw Error('Pilih native/browser dari root checkout.');
const original = join(folder, 'verify-sales-draft.mjs');
const bytes = await readFile(original);
const hash = (v) => createHash('sha256').update(v).digest('hex');
const checkpoint = JSON.parse(
  await readFile(join(root, '.local/LOCAL024_PUBLIKASI_CHECKPOINT_2026-10-14.json'), 'utf8'),
);
const expected = checkpoint.precision.files.find(
  (f) => f.path === 'tools/local-review/verify-sales-draft.mjs',
)?.sha256;
if (!expected || hash(bytes) !== expected)
  throw Error('Runner terlindungi berubah; perlu koordinasi.');
let source = bytes.toString('utf8');
if (phase === 'native' || phase === 'native-guard') {
  const target = 'apps/api/test/security/sales-draft.postgres.integration.test.ts';
  if (source.split(target).length - 1 !== 2) throw Error('Pemetaan native berubah.');
  source = source.replaceAll(
    target,
    phase === 'native'
      ? 'apps/api/test/security/sales-draft-acceptance.postgres.integration.test.ts'
      : 'apps/api/test/security/sales-draft-runtime-boundary.postgres.integration.test.ts',
  );
} else {
  const target = "LOCAL024_BROWSER_FOCUS: 'context'";
  if (source.split(target).length - 1 !== 1) throw Error('Pemetaan fokus browser berubah.');
  source = source.replace(
    target,
    "LOCAL024_BROWSER_FOCUS: '" +
      (phase === 'browser-stock'
        ? 'acceptance-stock'
        : phase === 'browser-lines'
          ? 'acceptance-lines'
          : 'acceptance') +
      "'",
  );
}
source = source.replace(
  'const evidence = {',
  "const evidence = {\n  acceptanceOverlay: '" + phase + "',",
);
const temporary = join(folder, '.local024-acceptance-' + randomUUID() + '.mjs');
const audit = {
  phase,
  sourceSha256: hash(bytes),
  overlaySha256: hash(source),
  onlyTestSelectionChanged: true,
  guardUnchanged: true,
  exitCode: null,
};
await mkdir(join(root, '.local'), { recursive: true });
try {
  await writeFile(temporary, source, { flag: 'wx' });
  const child = spawn(
    process.execPath,
    [temporary, phase.startsWith('native') ? 'writer' : 'pos-context'],
    { cwd: root, windowsHide: true, stdio: 'inherit' },
  );
  const code = await new Promise((done, reject) => {
    child.once('error', reject);
    child.once('exit', done);
  });
  audit.exitCode = code;
  if (code !== 0) process.exitCode = 1;
} finally {
  await unlink(temporary);
  await writeFile(
    join(root, '.local/local024-acceptance-overlay-' + phase + '.json'),
    JSON.stringify(audit, null, 2) + '\n',
  );
}
