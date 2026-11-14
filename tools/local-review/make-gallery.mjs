import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const standalone = process.argv.slice(2).length === 1 && process.argv[2] === '--standalone';
if (process.argv.slice(2).length && !standalone)
  throw new Error('Pilihan yang tersedia hanya --standalone untuk galeri satu berkas.');
const runs = join(root, '.local/local-review');
const eligible = readdirSync(runs)
  .sort()
  .reverse()
  .filter((name) => {
    const evidence = join(runs, name, 'evidence.json');
    if (!existsSync(evidence)) return false;
    const item = JSON.parse(readFileSync(evidence, 'utf8'));
    return (
      item.result === 'PASS' &&
      item.native?.files?.includes(
        'apps/api/test/security/public-catalog.postgres.integration.test.ts',
      )
    );
  });
if (!eligible[0])
  throw new Error('Belum ada bukti katalog end-to-end yang lulus. Galeri tidak dibuat.');
const folder = join(runs, eligible[0]),
  screens = join(folder, 'browser');
const names = readdirSync(screens)
  .filter((name) =>
    /^public-(home|catalog|detail|tentang|lokasi|kontak)-(360|820|1280)\.png$/.test(name),
  )
  .sort();
const labels = {
  home: 'Beranda',
  catalog: 'Katalog',
  detail: 'Detail produk',
  tentang: 'Tentang toko',
  lokasi: 'Lokasi',
  kontak: 'Kontak',
};
let sections = names
  .map((name) => {
    const match = /^public-(\w+)-(\d+)\.png$/.exec(name);
    const source = standalone
      ? 'data:image/png;base64,' + readFileSync(join(screens, name)).toString('base64')
      : 'browser/' + name;
    return `<article><h2>${labels[match[1]]} - ${match[2]} px</h2><a href="${source}" ${standalone ? `download="${name}"` : 'target="_blank" rel="noopener"'}><img src="${source}" alt="Tampilan ${labels[match[1]]} pada ${match[2]} piksel dalam demo Data contoh" loading="lazy"></a></article>`;
  })
  .join('\n');
const adminFolder = join(folder, 'screenshots');
const adminNames = existsSync(adminFolder)
  ? readdirSync(adminFolder)
      .filter((name) => /^admin-site-(preview-(360|820|1280)|published-1280)\.png$/.test(name))
      .sort()
  : [];
for (const name of adminNames) {
  const width = /-(\d+)\.png$/.exec(name)[1];
  const published = name.startsWith('admin-site-published-');
  const source = standalone
    ? 'data:image/png;base64,' + readFileSync(join(adminFolder, name)).toString('base64')
    : 'screenshots/' + name;
  sections += `<article><h2>Admin ${published ? 'penerbitan' : 'baca/pratinjau'} situs - ${width} px</h2><a href="${source}" ${standalone ? `download="${name}"` : 'target="_blank" rel="noopener"'}><img src="${source}" alt="${published ? 'Pengaturan situs setelah penerbitan sintetis' : 'Pengaturan dan pratinjau situs belum disimpan'} pada ${width} piksel, Data contoh" loading="lazy"></a></article>`;
}
const adminStatus = adminNames.some((name) => name.startsWith('admin-site-published-'))
  ? 'Admin baca, pratinjau, penerbitan dan penarikan situs non-price telah diuji. Perubahan harga serta jalur persetujuan lanjutan belum diterima.'
  : adminNames.length === 3
    ? 'Admin baca/pratinjau situs telah diuji; penerbitan situs masih tahap berikutnya.'
    : 'Admin situs belum diterima dalam bukti galeri ini.';
const html = `<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Review lokal TB Putra SR</title><style>body{font:16px/1.6 Arial,sans-serif;background:#f4f5f7;color:#152033;margin:0}main{max-width:1150px;margin:auto;padding:28px}h1{line-height:1.2}aside{background:#fff;border-left:5px solid #b82432;padding:18px;border-radius:6px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:22px}article{background:white;padding:20px;border:1px solid #dce1e8;border-radius:6px}h2{font-size:20px}img{display:block;width:100%;height:auto;border:1px solid #dce1e8}a:focus-visible{outline:3px solid #b82432}code{overflow-wrap:anywhere}</style><main><h1>Review tampilan TB Putra SR</h1><aside><strong>Demonstrasi lokal - Data contoh.</strong> Produk dan transaksi memakai data sintetis. Kontak, alamat dan jam buka demo mengikuti konfigurasi yang disetujui owner; UAT/produksi tidak diubah. Ini galeri gambar hasil pengujian. Tidak ada pengiriman pesan atau transaksi dari galeri. ${adminStatus} Harga nominal, gambar produk yang disetujui dan modul transaksi lanjutan belum diterima.</aside><p>Bukti pengujian: <code>${eligible[0]}</code>. Tampilan diambil dari browser yang membaca API nyata dan PostgreSQL sintetis. Klik gambar untuk ${standalone ? 'menyimpan PNG ukuran penuh' : 'melihat ukuran penuh'}.</p><div class="grid">${sections}</div></main></html>`;
const path = join(folder, standalone ? 'review-klien-mandiri.html' : 'review-klien.html');
writeFileSync(path, html);
if (standalone) writeFileSync(join(root, '.local/review-klien-mandiri.html'), html);
console.log(
  JSON.stringify({
    run: eligible[0],
    screenshots: names.length + adminNames.length,
    gallery: path,
  }),
);
