import { readFile, writeFile, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const folder = dirname(fileURLToPath(import.meta.url)),
  root = resolve(folder, '../..');
if (process.argv.length !== 2 || resolve(process.cwd()) !== root)
  throw Error('Build hanya dari checkout ini.');
const sha = (v) => createHash('sha256').update(v).digest('hex'),
  baseline = JSON.parse(
    (await readFile(join(root, '.local/LOCAL025_PART4_BEFORE_2026-10-15.json'), 'utf8')).replace(
      /^\uFEFF/,
      '',
    ),
  ),
  bytes = await readFile(join(folder, 'prepare-pos-operations.mjs'));
const clean = JSON.parse(
  await readFile(join(root, '.local/LOCAL025_PART4_CLEAN_BASEFILES_2026-10-15.json'), 'utf8'),
);
if (
  [...baseline.files, ...clean].find(
    (f) => f.path === 'tools/local-review/prepare-pos-operations.mjs',
  )?.sha256 !== sha(bytes)
)
  throw Error('Runner build terlindungi berubah.');
const target = 'measured.freeD < 6 * 1024 ** 3';
if (bytes.toString().split(target).length !== 2) throw Error('Guard build tidak sesuai.');
const source = bytes
    .toString()
    .replace(
      'freeD=[long](Get-PSDrive D).Free',
      'freeC=[long](Get-PSDrive C).Free;freeD=[long](Get-PSDrive D).Free',
    )
    .replace(
      target,
      `(measured.freeD < 10 * 1024 ** 3 || measured.freeD < 19466752000 - 7 * 1024 ** 3 || measured.freeC < 12 * 1024 ** 3 || measured.freeC < 23016873984 + 4127875072 - 5 * 1024 ** 3)`,
    ),
  temp = join(folder, '.local025-registered-build-' + randomUUID() + '.mjs'),
  proof = {
    sourceSha256: sha(bytes),
    overlaySha256: sha(source),
    originalRamGuardUnchanged: true,
    maxCumulativeGrowthDGiB: 7,
    originalD: 19466752000,
    maxCumulativeGrowthCGiB: 5,
    originalC: 23016873984,
    userRecoveryC: 4127875072,
    exitCode: null,
  };
try {
  await writeFile(temp, source, { flag: 'wx' });
  const child = spawn(process.execPath, [temp], { cwd: root, windowsHide: true, stdio: 'inherit' });
  proof.exitCode = await new Promise((done, reject) => {
    child.once('error', reject);
    child.once('exit', done);
  });
  if (proof.exitCode !== 0) process.exitCode = 1;
} finally {
  await unlink(temp);
  await writeFile(
    join(root, '.local/LOCAL025_PART5_BUILD_OVERLAY_2026-10-15.json'),
    JSON.stringify(proof, null, 2),
  );
}
