import { readFile, writeFile, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const folder = dirname(fileURLToPath(import.meta.url)),
  root = resolve(folder, '../..'),
  phase = process.argv[2];
if (
  ![
    'policy',
    'native',
    'http',
    'http-delta',
    'browser',
    'recovery',
    'upgrade-race',
    'delta',
  ].includes(phase) ||
  process.argv.length !== 3 ||
  resolve(process.cwd()) !== root
)
  throw Error('Pilih tahap policy/native/http/browser dari checkout ini.');
const bytes = await readFile(join(folder, 'verify-sales-draft.mjs')),
  sha = (v) => createHash('sha256').update(v).digest('hex');
const baseline = JSON.parse(
  (await readFile(join(root, '.local/LOCAL025_PART4_BEFORE_2026-10-15.json'), 'utf8')).replace(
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
    throw Error('Salinan dev belum siap.');
  for (const p of ['sales/confirm/workspace.tsx', 'inventory/inventory-workspaces.tsx'])
    if (
      sha(await readFile(join(copy.app, 'app', p))) !==
      sha(await readFile(join(root, 'apps/operations-web/app', p)))
    )
      throw Error('Salinan browser berbeda ' + p);
}
const file =
  phase === 'policy'
    ? 'apps/api/test/security/sales-reservation-policy.postgres.integration.test.ts'
    : phase === 'http' || phase === 'http-delta'
      ? 'apps/api/test/security/sales-delivery-http.postgres.integration.test.ts'
      : phase === 'upgrade-race'
        ? 'apps/api/test/security/sales-reservation-upgrade-race.postgres.integration.test.ts'
        : phase === 'recovery'
          ? 'apps/api/test/security/sales-delivery-recovery.postgres.integration.test.ts'
          : phase === 'browser'
            ? 'apps/api/test/security/sales-delivery.browser.integration.test.ts'
            : 'apps/api/test/security/sales-delivery-reservation.postgres.integration.test.ts';
await readFile(join(root, file));
const files =
  phase === 'native'
    ? [
        file,
        ...[
          'sales-settlement-intent.postgres.integration.test.ts',
          'sales-confirm-manual.postgres.integration.test.ts',
          'sales-confirm.postgres.integration.test.ts',
          'sales-transfer-compat.postgres.integration.test.ts',
        ].map((p) => 'apps/api/test/security/' + p),
      ]
    : phase === 'delta'
      ? [file, 'apps/api/test/security/sales-delivery-http.postgres.integration.test.ts']
      : phase === 'http'
        ? [
            file,
            ...[
              'sales-settlement-intent-http.postgres.integration.test.ts',
              'sales-confirm-manual-http.postgres.integration.test.ts',
              'sales-confirm-http.postgres.integration.test.ts',
            ].map((p) => 'apps/api/test/security/' + p),
          ]
        : [file];
const target = 'apps/api/test/security/sales-draft.postgres.integration.test.ts';
if (bytes.toString().split(target).length !== 3) throw Error('Pemetaan runner berubah.');
const source = bytes
    .toString()
    .replaceAll(target, files.join("','"))
    .replace('const evidence = {', `const evidence = {\n local025Part4:'${phase}',`),
  temp = join(folder, '.local025-delivery-' + randomUUID() + '.mjs');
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
    join(root, '.local/LOCAL025_PART4_' + phase + '_OVERLAY_2026-10-15.json'),
    JSON.stringify(proof, null, 2),
  );
}
