import { readFile, writeFile, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const folder = dirname(fileURLToPath(import.meta.url)),
  root = resolve(folder, '../..');
const modes = {
  native: 'apps/api/test/security/sales-order-approval.postgres.integration.test.ts',
  race: 'apps/api/test/security/sales-order-approval.postgres.integration.test.ts',
  http: 'apps/api/test/security/sales-order-approval.http.postgres.integration.test.ts',
  quorum: 'apps/api/test/security/sales-order-approval.http.postgres.integration.test.ts',
  lineage: 'apps/api/test/security/sales-order-approval.http.postgres.integration.test.ts',
  assignment: 'apps/api/test/security/sales-order-approval.http.postgres.integration.test.ts',
  'recovery-submit':
    'apps/api/test/security/sales-order-approval.recovery.postgres.integration.test.ts',
  browser: 'apps/api/test/security/sales-order-approval.browser.integration.test.ts',
  'browser-approved': 'apps/api/test/security/sales-order-approval.browser.integration.test.ts',
  recovery: 'apps/api/test/security/sales-order-approval.recovery.postgres.integration.test.ts',
  upgrade: 'apps/api/test/security/sales-order-approval.upgrade.postgres.integration.test.ts',
};
const mode = process.argv[2] ?? 'native';
if (!(mode in modes)) throw Error('Mode tidak didukung.');
if (process.argv.length > 3 || resolve(process.cwd()) !== root)
  throw Error('Jalankan hanya dari checkout ini.');
const sha = (v) => createHash('sha256').update(v).digest('hex'),
  bytes = await readFile(join(folder, 'verify-sales-draft.mjs'));
const baseline = JSON.parse(
  (await readFile(join(root, '.local/LOCAL025_PART7_BEFORE_2026-10-16.json'), 'utf8')).replace(
    /^\uFEFF/,
    '',
  ),
);
if (
  baseline.files.find((f) => f.path === 'tools/local-review/verify-sales-draft.mjs')?.sha256 !==
  sha(bytes)
)
  throw Error('Runner dasar berubah.');
const target = 'apps/api/test/security/sales-draft.postgres.integration.test.ts',
  guard = 'measured.freeD < 6 * 1024 ** 3',
  cold = "capacity('sebelum-pg-dingin', 4);";
if (
  bytes.toString().split(target).length !== 3 ||
  bytes.toString().split(guard).length !== 2 ||
  bytes.toString().split(cold).length !== 2
)
  throw Error('Struktur runner berubah.');
const source = bytes
  .toString()
  .replaceAll(target, modes[mode])
  .replace('const evidence = {', "const evidence = {\n local025Part7:'" + mode + "',")
  .replace(
    cold,
    "const engineProbe = raw(['info','--format','{{.ID}}']); const warm=engineProbe.status===0&&engineProbe.stdout.trim().length>0; evidence.initialStack={dockerEngineAlreadyRunning:warm,engineIncludedInAvailable:warm,newPostgresLimitMiB:768,nativeApiEstimateMiB:512,startupMarginMiB:768,reserveGiB:1}; capacity(warm?'sebelum-pg-docker-sudah-aktif':'sebelum-pg-dingin',warm?2:4);",
  )
  .replace(
    'freeD=[long](Get-PSDrive D).Free',
    'freeC=[long](Get-PSDrive C).Free;freeD=[long](Get-PSDrive D).Free',
  )
  .replace(
    guard,
    '(measured.freeD < 10 * 1024 ** 3 || 19466752000 - measured.freeD > 7 * 1024 ** 3 || measured.freeC < 12 * 1024 ** 3 || 23016873984 + 4127875072 - measured.freeC > 5 * 1024 ** 3)',
  );
const prepared = source
  .replace('const testEnv = {', "const testEnv = { LOCAL025_APPROVAL_TEST_MODE:'" + mode + "',")
  .replace(
    "'--no-file-parallelism',",
    "'--no-file-parallelism'," +
      (mode === 'race'
        ? "'--testNamePattern=Dua delivery pending bersaing stok',"
        : mode === 'quorum'
          ? "'--testNamePattern=07 dua checker',"
          : mode === 'lineage'
            ? "'--testNamePattern=legacy',"
            : mode === 'assignment'
              ? "'--testNamePattern=12 penugasan|13 producer',"
              : ''),
  );
const temp = join(folder, '.local025-approval-workflow-' + randomUUID() + '.mjs'),
  proof = {
    sourceSha256: sha(bytes),
    overlaySha256: sha(prepared),
    scannerGuardUnchanged: true,
    reserveGiB: 1,
    maxGrowthDGiB: 7,
    originalD: 19466752000,
    exitCode: null,
  };
try {
  await writeFile(temp, prepared, { flag: 'wx' });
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
    join(root, '.local/LOCAL025_PART7_' + mode.toUpperCase() + '_OVERLAY_2026-10-16.json'),
    JSON.stringify(proof, null, 2),
  );
}
