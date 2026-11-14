import { readFile, writeFile, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const folder = dirname(fileURLToPath(import.meta.url)),
  root = resolve(folder, '../..'),
  dev = process.argv[2] === '--prepare-dev';
if (resolve(process.cwd()) !== root || process.argv.length !== (dev ? 3 : 2))
  throw Error('Jalankan dari checkout ini.');
const measured = spawnSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    "$ErrorActionPreference='Stop';$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory;@{available=[long]$m.AvailableBytes;committed=[long]$m.CommittedBytes;limit=[long]$m.CommitLimit;freeC=[long](Get-PSDrive C).Free;freeD=[long](Get-PSDrive D).Free}|ConvertTo-Json -Compress",
  ],
  { encoding: 'utf8', windowsHide: true, timeout: 15000 },
);
if (measured.status !== 0) throw Error('Guard build tidak tersedia.');
const m = JSON.parse(measured.stdout);
if (
  m.available < (dev ? 1.05 : 4) * 1024 ** 3 ||
  m.committed / m.limit >= 0.9 ||
  m.freeD < 10 * 1024 ** 3 ||
  19466752000 - m.freeD > 7 * 1024 ** 3 ||
  m.freeC < 12 * 1024 ** 3 ||
  23016873984 + 4127875072 - m.freeC > 5 * 1024 ** 3
)
  throw Error('Batas kapasitas build belum terpenuhi.');
const bytes = await readFile(join(folder, 'prepare-pos-operations.mjs'), 'utf8'),
  guard = 'measured.freeD < 6 * 1024 ** 3';
if (bytes.split(guard).length !== 2 || !bytes.includes('.local/pos-operations-build-current.json'))
  throw Error('Builder dasar berubah.');
const source = bytes
  .replaceAll(
    '.local/pos-operations-build-current.json',
    '.local/sales-approval-operations-build-current.json',
  )
  .replace(
    'freeD=[long](Get-PSDrive D).Free',
    'freeC=[long](Get-PSDrive C).Free;freeD=[long](Get-PSDrive D).Free',
  )
  .replace(
    guard,
    '(measured.freeD < 10 * 1024 ** 3 || 19466752000-measured.freeD > 7 * 1024 ** 3 || measured.freeC < 12 * 1024 ** 3 || 23016873984+4127875072-measured.freeC > 5 * 1024 ** 3)',
  );
const temp = join(folder, '.local025-approval-web-' + randomUUID() + '.mjs'),
  sha = (v) => createHash('sha256').update(v).digest('hex'),
  proof = {
    at: new Date().toISOString(),
    mode: dev ? 'development' : 'production',
    sourceSha256: sha(bytes),
    overlaySha256: sha(source),
    previousPointerPreserved: true,
    resources: m,
    exitCode: null,
  };
try {
  await writeFile(temp, source, { flag: 'wx' });
  const child = spawn(process.execPath, [temp, ...(dev ? ['--prepare-dev'] : [])], {
    cwd: root,
    windowsHide: true,
    stdio: 'inherit',
  });
  proof.exitCode = await new Promise((done, fail) => {
    child.once('error', fail);
    child.once('exit', done);
  });
  if (proof.exitCode !== 0) process.exitCode = 1;
} finally {
  await unlink(temp);
  await writeFile(
    join(
      root,
      '.local/LOCAL025_PART7_WEB_' + (dev ? 'DEV' : 'PRODUCTION') + '_PREPARE_2026-10-16.json',
    ),
    JSON.stringify(proof, null, 2),
  );
}

if (!dev && proof.exitCode === 0) {
  const pointer = join(root, '.local/sales-approval-operations-build-current.json'),
    copy = JSON.parse(await readFile(pointer, 'utf8')),
    result = JSON.parse(await readFile(join(copy.output, 'result.json'), 'utf8'));
  if (result.code !== 0 || result.capacityStopped) throw Error('Build produksi belum lulus.');
  await writeFile(pointer, JSON.stringify({ ...copy, mode: 'production' }, null, 2));
}
