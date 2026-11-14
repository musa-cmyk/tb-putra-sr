import { readFile, writeFile, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const folder = dirname(fileURLToPath(import.meta.url)),
  root = resolve(folder, '../..'),
  phase = process.argv[2];
if (
  !['native', 'regression', 'http', 'http-regression', 'browser', 'recovery', 'upgrade'].includes(
    phase,
  ) ||
  process.argv.length !== 3 ||
  resolve(process.cwd()) !== root
)
  throw Error('Tahap/checkout tidak sah.');
const sha = (v) => createHash('sha256').update(v).digest('hex');
const bytes = await readFile(join(folder, 'verify-sales-draft.mjs'));
const baseline = JSON.parse(
  (await readFile(join(root, '.local/LOCAL025_PART5_BEFORE_2026-10-15.json'), 'utf8')).replace(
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
    throw Error('Salinan development belum siap.');
  const p = 'app/sales/confirm/workspace.tsx';
  if (
    sha(await readFile(join(copy.app, p))) !==
    sha(await readFile(join(root, 'apps/operations-web', p)))
  )
    throw Error('Salinan UI berbeda.');
}
const files =
  phase === 'http-regression'
    ? [
        'sales-delivery-http',
        'sales-settlement-intent-http',
        'sales-confirm-manual-http',
        'sales-confirm-http',
      ].map((p) => 'apps/api/test/security/' + p + '.postgres.integration.test.ts')
    : phase === 'regression'
      ? [
          'sales-confirm',
          'sales-confirm-manual',
          'sales-settlement-intent',
          'sales-delivery-reservation',
          'sales-transfer-compat',
        ].map((p) => 'apps/api/test/security/' + p + '.postgres.integration.test.ts')
      : [
          'apps/api/test/security/sales-registered-cash.' +
            (phase === 'upgrade'
              ? 'upgrade.postgres'
              : phase === 'browser'
                ? 'browser'
                : phase === 'http'
                  ? 'http.postgres'
                  : phase === 'recovery'
                    ? 'recovery.postgres'
                    : 'postgres') +
            '.integration.test.ts',
        ];
for (const p of files) await readFile(join(root, p));
const target = 'apps/api/test/security/sales-draft.postgres.integration.test.ts',
  guard = 'measured.freeD < 6 * 1024 ** 3';
if (bytes.toString().split(target).length !== 3 || bytes.toString().split(guard).length !== 2)
  throw Error('Pemetaan/guard runner berubah.');
const source = bytes
  .toString()
  .replace(
    "capacity('sebelum-pg-dingin', 4);",
    `const engineProbe = raw(['info','--format','{{.ID}}']);
  const engineAlreadyRunning = engineProbe.status === 0 && engineProbe.stdout.trim().length > 0;
  evidence.initialStack = {dockerEngineAlreadyRunning: engineAlreadyRunning, engineIncludedInAvailable: engineAlreadyRunning, newPostgresLimitMiB:768, nativeApiEstimateMiB:512, startupMarginMiB:768, extraReserveGiB:1, scannerGuardUnchanged:true};
  capacity(engineAlreadyRunning ? 'sebelum-pg-docker-sudah-aktif' : 'sebelum-pg-dingin', engineAlreadyRunning ? 2 : 4);`,
  )
  .replaceAll(target, files.join("','"))
  .replace('const evidence = {', `const evidence = {\n local025Part5:'${phase}',`)
  .replace(
    'freeD=[long](Get-PSDrive D).Free',
    'freeC=[long](Get-PSDrive C).Free;freeD=[long](Get-PSDrive D).Free',
  )
  .replace(
    guard,
    '(measured.freeD < 10 * 1024 ** 3 || measured.freeD < 19466752000 - 7 * 1024 ** 3 || measured.freeC < 12 * 1024 ** 3 || measured.freeC < 23016873984 + 4127875072 - 5 * 1024 ** 3)',
  );
const temp = join(folder, '.local025-registered-' + randomUUID() + '.mjs');
const proof = {
  phase,
  sourceSha256: sha(bytes),
  overlaySha256: sha(source),
  maxCumulativeGrowthDGiB: 7,
  originalD: 19466752000,
  maxCumulativeGrowthCGiB: 5,
  originalC: 23016873984,
  userRecoveryC: 4127875072,
  reserveAndCommittedGuardsUnchanged: true,
  scannerGuardUnchanged: true,
  initialEstimate:
    'Docker sudah aktif dan terhitung Available: tambahan PG768MiB+API512MiB+margin768MiB=2GiB; reserve1GiB. Engine belum siap: tetap4+1GiB.',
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
    join(root, '.local/LOCAL025_PART5_' + phase + '_OVERLAY_2026-10-15.json'),
    JSON.stringify(proof, null, 2),
  );
}
