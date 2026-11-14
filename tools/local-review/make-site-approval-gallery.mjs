import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..'),
  reviews = join(root, '.local/local-review');
if (process.argv.length !== 2) throw new Error('Perintah tidak menerima path atau URL.');
const phases = [
  ['maker-pending', 'Pembuat mengajukan; situs belum berubah'],
  ['checker', 'Pemeriksa independen meninjau isi publik'],
  ['approved', 'Persetujuan akhir berhasil'],
  ['drift-rejected', 'Perubahan versi ditolak; pengajuan baru diperlukan'],
  ['stale-returned', 'Pemeriksa mengembalikan pengajuan stale tanpa mengubah situs'],
  ['replacement-pending', 'Pembuat membuat pengajuan pengganti setelah meninjau ulang'],
  ['replacement-approved', 'Pengajuan pengganti disetujui dengan snapshot baru'],
];
const shots = phases.flatMap(([slug, label]) =>
  [360, 820, 1280].map((width) => ({
    file: `site-approval-${slug}-${width}.png`,
    label: `${label} — ${width} piksel`,
  })),
);
const run = readdirSync(reviews)
  .filter((name) => /^\d{4}-/.test(name))
  .sort()
  .reverse()
  .find((name) => {
    const folder = join(reviews, name),
      file = join(folder, 'evidence.json');
    if (!existsSync(file)) return false;
    const e = JSON.parse(readFileSync(file, 'utf8'));
    return (
      e.result === 'PASS' &&
      e.native?.files?.includes(
        'apps/api/test/security/site-approval.postgres.integration.test.ts',
      ) &&
      e.native.failed === 0 &&
      e.native.skipped === 0 &&
      e.source_mismatches?.length === 0 &&
      e.cleanup?.container_removed &&
      e.cleanup?.volume_removed &&
      e.recovery?.length === 3 &&
      e.recovery.every(
        (item) => item.result === 'PASS' && item.source_unchanged && item.mismatches.length === 0,
      ) &&
      shots.every((shot) => existsSync(join(folder, 'screenshots', shot.file)))
    );
  });
if (!run) throw new Error('Belum ada bukti persetujuan situs yang lulus lengkap dengan pemulihan.');
const folder = join(reviews, run),
  e = JSON.parse(readFileSync(join(folder, 'evidence.json'), 'utf8'));
const escape = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
const cards = shots
  .map((shot) => {
    const png = readFileSync(join(folder, 'screenshots', shot.file));
    if (!png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
      throw new Error('Gambar tidak sah.');
    return `<article><h2>${escape(shot.label)}</h2><img src="data:image/png;base64,${png.toString('base64')}" alt="${escape(shot.label)} — Data contoh"></article>`;
  })
  .join('');
const html = `<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Review persetujuan publikasi TB Putra SR</title><style>body{margin:0;background:#f3f6f4;color:#15211b;font:16px/1.6 Arial,sans-serif}main{max-width:1280px;margin:auto;padding:24px}aside,article{padding:20px;background:white;border:1px solid #d7ddd9;border-radius:10px;margin:20px 0}img{width:100%;height:auto}</style><main><h1>Persetujuan publikasi situs</h1><aside><strong>Data contoh — galeri lokal.</strong> Buka di komputer pengguna atau berbagi layar manual. Gambar berasal dari aplikasi/API/PostgreSQL sintetis sungguhan. Tombol dalam gambar tidak menjalankan transaksi; tidak ada akun klien, akses internet atau data bisnis nyata.</aside><p>Run ${escape(run)}: ${e.native.passed} tes lulus tanpa skip; tiga pemulihan logis cocok. Urutan: pembuat mengajukan, pemeriksa berbeda meninjau, situs berubah setelah persetujuan akhir. Perubahan versi sebelum persetujuan ditolak. Dua puluh satu gambar dan pemeriksaan axe pada 360/820/1280 piksel.</p><p>Jalur ini hanya publish/unpublish non-price pada situs yang sudah terkonfigurasi. Harga angka, perubahan kebijakan harga, attachment, promo, analytics riil dan persetujuan publikasi pertama versi 0 belum tersedia. Policy/checker usaha belum dibuat; printer dan teknologi bantu belum diuji.</p>${cards}</main></html>`;
if (/<script|<iframe|src=["']https?:/i.test(html)) throw new Error('Galeri harus mandiri.');
writeFileSync(join(folder, 'review-site-approval-mandiri.html'), html);
writeFileSync(join(root, '.local/review-site-approval-mandiri.html'), html);
console.log(
  JSON.stringify({
    result: 'PASS',
    run,
    screenshots: shots.length,
    output: '.local/review-site-approval-mandiri.html',
  }),
);
