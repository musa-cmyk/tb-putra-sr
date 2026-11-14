import { readFile, writeFile, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const folder = dirname(fileURLToPath(import.meta.url)),
  root = resolve(folder, '../..'),
  phase = process.argv[2];
if (
  !['native', 'http', 'http-delta', 'browser'].includes(phase) ||
  process.argv.length !== 3 ||
  resolve(process.cwd()) !== root
)
  throw Error('Pilih native/http/http-delta/browser dari checkout ini.');
const bytes = await readFile(join(folder, 'verify-sales-draft.mjs')),
  sha = (v) => createHash('sha256').update(v).digest('hex');
const baseline = JSON.parse(
  (await readFile(join(root, '.local/LOCAL025_PART3_BEFORE_2026-10-15.json'), 'utf8')).replace(
    /^\uFEFF/,
    '',
  ),
);
if (
  baseline.files.find((f) => f.path === 'tools/local-review/verify-sales-draft.mjs')?.sha256 !==
  sha(bytes)
)
  throw Error('Runner terlindungi berubah.');
if (phase === 'browser') {
  const copy = JSON.parse(
    await readFile(join(root, '.local/pos-operations-build-current.json'), 'utf8'),
  );
  if (
    copy.mode !== 'development' ||
    !resolve(copy.app).startsWith(resolve(root, '.local/pos-operations-build') + '\\')
  )
    throw Error('Siapkan salinan dev sebelum DB browser.');
  for (const p of ['page.tsx', 'workspace.tsx'])
    if (
      sha(await readFile(join(copy.app, 'app/sales/confirm', p))) !==
      sha(await readFile(join(root, 'apps/operations-web/app/sales/confirm', p)))
    )
      throw Error('Hash halaman berbeda.');
}
const target = 'apps/api/test/security/sales-draft.postgres.integration.test.ts';
if (bytes.toString().split(target).length !== 3) throw Error('Pemetaan berubah.');
const selected =
  phase === 'native'
    ? [
        'sales-settlement-intent.postgres.integration.test.ts',
        'sales-confirm-manual.postgres.integration.test.ts',
        'sales-confirm.postgres.integration.test.ts',
      ]
    : phase === 'http-delta'
      ? ['sales-settlement-intent-http.postgres.integration.test.ts']
      : phase === 'http'
        ? [
            'sales-settlement-intent-http.postgres.integration.test.ts',
            'sales-confirm-manual-http.postgres.integration.test.ts',
            'sales-confirm-http.postgres.integration.test.ts',
          ]
        : ['sales-settlement-intent.browser.integration.test.ts'];
const source = bytes
    .toString()
    .replaceAll(target, selected.map((p) => 'apps/api/test/security/' + p).join("','"))
    .replace('const evidence = {', `const evidence = {\n local025Part3:'${phase}',`),
  temp = join(folder, '.local025-intent-' + randomUUID() + '.mjs');
const proof = {
  phase,
  sourceSha256: sha(bytes),
  overlaySha256: sha(source),
  originalGuardUnchanged: true,
  exitCode: null,
};
try {
  await writeFile(temp, source, { flag: 'wx' });
  const child = spawn(process.execPath, [temp, 'writer'], {
    cwd: root,
    windowsHide: true,
    stdio: 'inherit',
  });
  proof.exitCode = await new Promise((done, reject) => {
    child.once('error', reject);
    child.once('exit', done);
  });
  if (proof.exitCode !== 0) process.exitCode = 1;
} finally {
  await unlink(temp);
  await writeFile(
    join(root, '.local/LOCAL025_PART3_' + phase + '_OVERLAY_2026-10-15.json'),
    JSON.stringify(proof, null, 2),
  );
}
