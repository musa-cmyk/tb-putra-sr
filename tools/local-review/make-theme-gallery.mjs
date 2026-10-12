import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const reviews = join(root, '.local/local-review');
const shots = [
  ...['light', 'dark'].flatMap((theme) =>
    [360, 820, 1280].map((width) => ({
      file: `admin-theme-detail-${theme}-${width}.png`,
      label: `Detail penjualan ${theme === 'light' ? 'terang' : 'gelap'} — ${width} piksel`,
    })),
  ),
  ...[
    ['home', 'Beranda'],
    ['customers', 'Pelanggan'],
    ['pricing', 'Pricing kosong'],
    ['approvals', 'Kotak persetujuan kosong'],
    ['sales-list', 'Daftar penjualan'],
  ].flatMap(([slug, label]) =>
    [360, 1280].map((width) => ({
      file: `admin-theme-${slug}-${width}.png`,
      label: `${label} gelap — ${width} piksel`,
    })),
  ),
];

if (process.argv.length !== 2) throw new Error('Perintah ini tidak menerima path atau URL.');
const selected = readdirSync(reviews)
  .sort()
  .reverse()
  .find((run) => {
    const folder = join(reviews, run);
    if (!existsSync(join(folder, 'evidence.json'))) return false;
    const evidence = JSON.parse(readFileSync(join(folder, 'evidence.json'), 'utf8'));
    return (
      evidence.result === 'PASS' &&
      evidence.native?.passed === 16 &&
      evidence.native.failed === 0 &&
      evidence.native.skipped === 0 &&
      evidence.source_mismatches?.length === 0 &&
      evidence.cleanup?.container_removed === true &&
      evidence.cleanup.volume_removed === true &&
      evidence.recovery?.length === 3 &&
      evidence.recovery.every(
        (item) => item.result === 'PASS' && item.source_unchanged && item.mismatches.length === 0,
      ) &&
      shots.every((shot) => existsSync(join(folder, 'screenshots', shot.file)))
    );
  });
if (!selected) throw new Error('Belum ada bukti browser tema yang lulus beserta pemulihan.');
const folder = join(reviews, selected);
const escape = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
const images = shots.map((shot) => {
  const png = readFileSync(join(folder, 'screenshots', shot.file));
  if (!png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    throw new Error('Format gambar tidak sah.');
  return `<article><h2>${escape(shot.label)}</h2><img src="data:image/png;base64,${png.toString('base64')}" alt="${escape(shot.label)} dengan Data contoh"></article>`;
});
const html = `<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Review tema admin TB Putra SR</title><style>body{margin:0;background:#f3f6f4;color:#15211b;font:16px/1.6 Arial,sans-serif}main{max-width:1280px;margin:auto;padding:24px}aside,article{padding:20px;background:white;border:1px solid #d7ddd9;border-radius:10px;margin:20px 0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:20px}img{width:100%;height:auto}code{overflow-wrap:anywhere}</style><main><h1>Review tema terang dan gelap admin</h1><aside><strong>Data contoh — galeri lokal.</strong> Gambar berasal dari browser aplikasi/API/database sintetis. Ini galeri gambar; tombol pada gambar tidak menjalankan transaksi. Tidak ada akun klien atau akses internet. Untuk meninjau bersama klien, buka berkas ini dan berbagi layar secara manual.</aside><p>Run ${escape(selected)}: 16 tes native/browser lulus tanpa skip, termasuk perubahan tema, bahasa, keyboard, cetak simulasi dan pencabutan izin. Tiga pemulihan database cocok. Halaman masuk gelap diuji tetapi tidak disertakan gambar. Pricing dan kotak persetujuan memakai keadaan kosong; formulir/detail semua modul belum diuji pada tema gelap. Pencetakan fisik dan teknologi bantu belum diuji.</p><div class="grid">${images.join('')}</div></main></html>`;
if (/<script|<iframe|src=["']https?:/i.test(html)) throw new Error('Galeri harus mandiri.');
writeFileSync(join(folder, 'review-theme-mandiri.html'), html);
writeFileSync(join(root, '.local/review-theme-mandiri.html'), html);
console.log(
  JSON.stringify({
    result: 'PASS',
    run: selected,
    screenshots: shots.length,
    output: '.local/review-theme-mandiri.html',
  }),
);
