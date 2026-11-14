import { readFile, writeFile, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const folder = dirname(fileURLToPath(import.meta.url)),
  root = resolve(folder, '../..'),
  phase = process.argv[2];
if (
  !['native', 'http', 'browser', 'recovery'].includes(phase) ||
  process.argv.length !== 3 ||
  resolve(process.cwd()) !== root
)
  throw Error('Pilih native/http/browser/recovery dari checkout ini.');
const bytes = await readFile(join(folder, 'verify-sales-draft.mjs')),
  sha = (v) => createHash('sha256').update(v).digest('hex');
const baseline = JSON.parse(
  (await readFile(join(root, '.local/LOCAL025_PART2_BEFORE_2026-10-15.json'), 'utf8')).replace(
    /^\uFEFF/,
    '',
  ),
);
if (
  baseline.files.find((f) => f.path === 'tools/local-review/verify-sales-draft.mjs')?.sha256 !==
  sha(bytes)
)
  throw Error('Runner terlindungi berubah.');
const target = 'apps/api/test/security/sales-draft.postgres.integration.test.ts';
if (phase === 'browser') {
  const copy = JSON.parse(
    await readFile(join(root, '.local/pos-operations-build-current.json'), 'utf8'),
  );
  if (
    copy.mode !== 'development' ||
    !resolve(copy.app).startsWith(resolve(root, '.local/pos-operations-build') + '\\')
  )
    throw Error('Siapkan salinan dev Operations sebelum DB browser.');
  for (const p of ['page.tsx', 'workspace.tsx'])
    if (
      sha(await readFile(join(copy.app, 'app/sales/confirm', p))) !==
      sha(await readFile(join(root, 'apps/operations-web/app/sales/confirm', p)))
    )
      throw Error('Salinan confirm berubah; siapkan ulang sebelum DB browser.');
}
if (phase === 'recovery') {
  const current = JSON.parse(
    await readFile(join(root, '.local/sales-confirm-recovery-build-current.json'), 'utf8'),
  );
  if (
    !resolve(current.file).startsWith(resolve(root, '.local/sales-confirm-recovery-build') + '\\')
  )
    throw Error('Worker recovery di luar namespace.');
  const manifest = JSON.parse(await readFile(current.manifest, 'utf8'));
  if (sha(await readFile(current.file)) !== manifest.sha256)
    throw Error('Hash worker recovery berubah.');
  for (const f of manifest.inputs) {
    const p = resolve(root, f.path);
    if (!p.startsWith(root + '\\') || sha(await readFile(p)) !== f.sha256)
      throw Error('Source worker berubah; build ulang sebelum membuat DB.');
  }
}
if (bytes.toString().split(target).length !== 3) throw Error('Pemetaan runner berubah.');
const file =
  phase === 'recovery'
    ? 'apps/api/test/security/sales-confirm-recovery.postgres.integration.test.ts'
    : phase === 'browser'
      ? 'apps/api/test/security/sales-confirm-manual.browser.integration.test.ts'
      : `apps/api/test/security/sales-confirm-manual${phase === 'http' ? '-http' : ''}.postgres.integration.test.ts`;
const selected =
  phase === 'http'
    ? [file, 'apps/api/test/security/sales-confirm-http.postgres.integration.test.ts']
    : [file];
const source = bytes
    .toString()
    .replaceAll(target, selected.join("','"))
    .replace('const evidence = {', `const evidence = {\n  local025Part2: '${phase}',`),
  temporary = join(folder, '.local025-manual-' + randomUUID() + '.mjs');
const audit = {
  phase,
  sourceSha256: sha(bytes),
  overlaySha256: sha(source),
  guardUnchanged: true,
  exitCode: null,
};
try {
  await writeFile(temporary, source, { flag: 'wx' });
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
  await unlink(temporary);
  await writeFile(
    join(root, '.local/LOCAL025_PART2_' + phase + '_OVERLAY_2026-10-15.json'),
    JSON.stringify(audit, null, 2),
  );
}
