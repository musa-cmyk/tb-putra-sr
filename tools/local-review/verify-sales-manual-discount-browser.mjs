import { readFile, writeFile, unlink, mkdir } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = dirname(fileURLToPath(import.meta.url));
const root = resolve(folder, '../..');
if (process.argv.length !== 2 || resolve(process.cwd()) !== root)
  throw Error('Jalankan dari root checkout; tidak menerima target eksternal.');
const hash = (value) => createHash('sha256').update(value).digest('hex');
const bytes = await readFile(join(folder, 'verify-sales-draft.mjs'));
const manifest = JSON.parse(
  await readFile(
    join(root, 'evidence/local-completion/LOCAL024_CHANGE_MANIFEST_2026-10-15.json'),
    'utf8',
  ),
);
const expected = manifest.candidates.find(
  (file) => file.path === 'tools/local-review/verify-sales-draft.mjs',
)?.sha256;
if (!expected || hash(bytes) !== expected)
  throw Error('Runner terlindungi berubah; perlu koordinasi.');
let source = bytes.toString('utf8');
const target = 'apps/api/test/security/sales-draft.postgres.integration.test.ts';
if (source.split(target).length - 1 !== 2) throw Error('Pemetaan tes runner berubah.');
source = source.replaceAll(
  target,
  'apps/api/test/security/sales-manual-discount.browser.integration.test.ts',
);
if (source.split('const evidence = {').length - 1 !== 1)
  throw Error('Pemetaan bukti runner berubah.');
source = source.replace(
  'const evidence = {',
  "const evidence = {\n  salesManualDiscountBrowserOverlay: 'LOCAL023_DISCOUNT_BROWSER',",
);
const temporary = join(folder, '.sales-manual-discount-browser-' + randomUUID() + '.mjs');
const run = new Date().toISOString().replace(/\D/g, '') + '_' + randomUUID();
const audit = {
  sourceSha256: hash(bytes),
  overlaySha256: hash(source),
  guardUnchanged: true,
  onlyTestSelectionAndEvidenceMarkerChanged: true,
  browserReserveGiB: 1,
  scannerRequired: false,
  capacityBasis: '.local/AUDIT_DASAR_GUARD_RAM_PURCHASING_2026-10-14.md',
  preflight: null,
  result: 'NOT_RUN',
  exitCode: null,
};
let created = false;
await mkdir(join(root, '.local'), { recursive: true });
try {
  const measured = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop';$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory;@{available=[long]$m.AvailableBytes;commit=[long]$m.CommittedBytes;limit=[long]$m.CommitLimit}|ConvertTo-Json -Compress",
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 },
  );
  if (measured.status !== 0) throw Error('Kapasitas host belum dapat diverifikasi.');
  audit.preflight = JSON.parse(measured.stdout);
  // Browser tanpa scanner: perkiraan startup dingin + beban baru + reserve 1 GiB.
  // Runner canonical memeriksa 4+1 GiB sebelum PG; tes mengukur tiap fase lagi.
  if (
    audit.preflight.available < 5 * 1024 ** 3 ||
    audit.preflight.commit / audit.preflight.limit >= 0.9
  ) {
    audit.result = 'BLOCKED_CAPACITY';
    process.exitCode = 2;
    console.log('BLOCKED_CAPACITY: startup browser tanpa scanner belum memenuhi anggaran fase.');
  } else {
    await writeFile(temporary, source, { flag: 'wx' });
    created = true;
    const child = spawn(process.execPath, [temporary, 'writer'], {
      cwd: root,
      windowsHide: true,
      stdio: 'inherit',
    });
    audit.exitCode = await new Promise((done, reject) => {
      child.once('error', reject);
      child.once('exit', done);
    });
    audit.result = audit.exitCode === 0 ? 'PASS' : 'FAIL';
    if (audit.exitCode !== 0) process.exitCode = 1;
  }
} finally {
  if (created) await unlink(temporary);
  await writeFile(
    join(root, '.local/sales-manual-discount-browser-overlay-' + run + '.json'),
    JSON.stringify(audit, null, 2) + '\n',
  );
}
