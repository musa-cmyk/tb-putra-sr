import { readFile, writeFile, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const folder = dirname(fileURLToPath(import.meta.url)),
  root = resolve(folder, '../..');
const uom = process.argv[2] === 'uom';
if (process.argv.length !== (uom ? 3 : 2) || resolve(process.cwd()) !== root)
  throw Error('Jalankan hanya dari checkout ini.');
const sha = (v) => createHash('sha256').update(v).digest('hex'),
  bytes = await readFile(join(folder, 'verify-sales-draft.mjs'));
const baseline = JSON.parse(
  (await readFile(join(root, '.local/LOCAL025_PART6_BEFORE_2026-10-16.json'), 'utf8')).replace(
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
  .replaceAll(
    target,
    uom
      ? 'apps/api/test/security/sales-confirm-uom-race.postgres.integration.test.ts'
      : 'apps/api/test/security/sales-confirm-source-race.postgres.integration.test.ts',
  )
  .replace(
    'const evidence = {',
    "const evidence = {\n local025Part6:'" + (uom ? 'uom-race' : 'source-race') + "',",
  )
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
const temp = join(folder, '.local025-source-race-' + randomUUID() + '.mjs'),
  proof = {
    sourceSha256: sha(bytes),
    overlaySha256: sha(source),
    scannerGuardUnchanged: true,
    reserveGiB: 1,
    maxGrowthDGiB: 7,
    originalD: 19466752000,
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
    join(
      root,
      uom
        ? '.local/LOCAL025_PART6_UOM_RACE_OVERLAY_2026-10-16.json'
        : '.local/LOCAL025_PART6_SOURCE_RACE_OVERLAY_2026-10-16.json',
    ),
    JSON.stringify(proof, null, 2),
  );
}
