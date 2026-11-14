import { readFile, writeFile, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const folder = dirname(fileURLToPath(import.meta.url)),
  root = resolve(folder, '../..');
const phase = process.argv[2];
if (
  !['native', 'http', 'browser'].includes(phase) ||
  process.argv.length !== 3 ||
  resolve(process.cwd()) !== root
)
  throw Error('Pilih native/http/browser dari root checkout.');
const bytes = await readFile(join(folder, 'verify-sales-draft.mjs'));
const sha = (v) => createHash('sha256').update(v).digest('hex');
if (phase === 'browser') {
  const copy = JSON.parse(
    await readFile(join(root, '.local/pos-operations-build-current.json'), 'utf8'),
  );
  if (
    copy.mode !== 'development' ||
    !resolve(copy.app).startsWith(resolve(root, '.local/pos-operations-build') + '\\')
  )
    throw Error('Siapkan salinan dev Operations sebelum menjalankan browser.');
  for (const p of ['page.tsx', 'workspace.tsx'])
    if (
      sha(await readFile(join(copy.app, 'app/sales/confirm', p))) !==
      sha(await readFile(join(root, 'apps/operations-web/app/sales/confirm', p)))
    )
      throw Error('Salinan halaman confirm berbeda; siapkan ulang sebelum membuat DB tes.');
}
const baseline = JSON.parse(
  (await readFile(join(root, '.local/LOCAL025_BEFORE_2026-10-15.json'), 'utf8')).replace(
    /^\uFEFF/,
    '',
  ),
);
if (
  baseline.files.find((f) => f.path === 'tools/local-review/verify-sales-draft.mjs')?.sha256 !==
  sha(bytes)
)
  throw Error('Runner terlindungi berubah; perlu koordinasi.');
const target = 'apps/api/test/security/sales-draft.postgres.integration.test.ts';
if (bytes.toString().split(target).length !== 3) throw Error('Pemetaan runner berubah.');
const source = bytes
  .toString()
  .replaceAll(
    target,
    phase === 'browser'
      ? 'apps/api/test/security/sales-confirm.browser.integration.test.ts'
      : `apps/api/test/security/sales-confirm${phase === 'http' ? '-http' : ''}.postgres.integration.test.ts`,
  )
  .replace('const evidence = {', `const evidence = {\n  local025Part: '${phase}',`);
const temp = join(folder, `.local025-confirm-${randomUUID()}.mjs`);
const audit = {
  phase,
  sourceSha256: sha(bytes),
  overlaySha256: sha(source),
  guardUnchanged: true,
  exitCode: null,
};
try {
  await writeFile(temp, source, { flag: 'wx' });
  const child = spawn(process.execPath, [temp, 'writer'], {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true,
  });
  audit.exitCode = await new Promise((done, reject) => {
    child.once('error', reject);
    child.once('exit', done);
  });
  if (audit.exitCode !== 0) process.exitCode = 1;
} finally {
  await unlink(temp);
  await writeFile(
    join(root, `.local/LOCAL025_${phase}_OVERLAY_2026-10-15.json`),
    JSON.stringify(audit, null, 2),
  );
}
