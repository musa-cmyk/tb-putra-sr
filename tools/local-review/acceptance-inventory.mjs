import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const sources = [
  '07-acceptance-criteria/08-Acceptance Criteria v0.1 TB Putra SR.md',
  '00-governance/PUBLIC_WEB_ADDENDUM_v1.0.md',
  '00-governance/MIGRATION_CUTOVER_ADDENDUM_v1.0.md',
  '00-governance/TECHNICAL_CONTRACT_ADDENDUM_v1.0.md',
  '08-prd/PRD_FINAL.md',
];
const manifests = ['f0-a', 'f0-b', 'f1-a', 'f2-a'];
const evidence = new Map();
const expand = (id) => {
  const match = id.match(/^(.*-)(\d+)\.\.(\d+)$/);
  return match
    ? Array.from(
        { length: Number(match[3]) - Number(match[2]) + 1 },
        (_, n) => match[1] + String(Number(match[2]) + n).padStart(match[2].length, '0'),
      )
    : [id];
};
for (const slice of manifests) {
  const file = `evidence/${slice}/manifest.json`;
  const data = JSON.parse(readFileSync(join(root, file), 'utf8'));
  const entries = Array.isArray(data.criteria)
    ? data.criteria
    : Object.entries(data.criteria).flatMap(([result, ids]) => ids.map((id) => ({ id, result })));
  for (const item of entries)
    for (const id of expand(item.id)) {
      const refs = evidence.get(id) ?? [];
      refs.push({
        slice,
        result: item.result,
        file,
        clause_limit:
          item.expected_vs_actual ??
          'Hanya cakupan slice pada manifest; bukan seluruh modul berikutnya.',
      });
      evidence.set(id, refs);
    }
}

const general = [
  'Respons resmi dari server',
  'Galat aman tanpa kebocoran',
  'Pemisahan perusahaan',
  'Batas cabang, gudang, kasir dan penugasan',
  'Izin tindakan diperiksa server',
  'Pembuat dan penyetuju berbeda',
  'Status hanya lewat perintah resmi',
  'Penolakan versi lama',
  'Permintaan ulang tanpa duplikasi',
  'Kunci ulang dengan isi berbeda ditolak',
  'Pembatalan semua perubahan saat gagal',
  'Kecocokan buku stok/uang dengan saldo',
  'Koreksi dengan transaksi penyeimbang',
  'Satu event per perubahan yang tersimpan',
  'Jejak audit lengkap',
  'Data sensitif disembunyikan',
  'Ketepatan angka uang dan jumlah',
  'Waktu dan izin tanggal mundur',
  'Halaman data berurutan',
  'Ekspor sesuai filter dan batas akses',
  'Berkas harus terkait pemilik yang sah',
  'Unduhan berkas berizin',
  'Pekerjaan panjang diproses terpantau',
  'Laporan menampilkan waktu data',
  'Kecepatan pembacaan',
  'Kecepatan perintah',
  'Kegagalan layanan pendukung aman',
  'Batas jumlah permintaan',
  'Ringkasan dampak sebelum tindakan',
  'Bukti hasil tindakan',
  'Tampilan memuat/kosong/galat',
  'Navigasi sesuai hak akses',
  'Tampilan responsif',
  'Aksesibilitas',
  'Bahasa dan format tampilan',
  'Jejak dukungan melalui ID permintaan',
];
const publicDescriptions = [
  'Beranda dan identitas toko',
  'Produk dan SKU terbit yang layak dijual saja',
  'Produk tidak terbit tidak dapat dibuka',
  'Biaya, margin, harga minimum dan jumlah stok tidak bocor',
  'Perubahan memakai produk resmi yang sama',
  'Harga jual dari daftar harga yang dipilih',
  'Mode kontak/sembunyi tidak membocorkan nominal',
  'Ketersediaan berupa label aman',
  'WhatsApp berisi konteks tanpa membuat transaksi',
  'Jam buka dan hari libur',
  'Perubahan cabang memiliki jejak versi',
  'Perusahaan berasal dari hostname tepercaya',
  'Cache tidak menghidupkan produk tersembunyi',
  'Tampilan ponsel, tablet dan desktop',
  'Navigasi dan pencarian dapat diakses',
  'Metadata dan sitemap hanya konten terbit',
];
const migrationDescriptions = [
  'Seed produksi bersih',
  'Unggah privat tanpa menulis data usaha',
  'Berkas tidak aman ditolak',
  'Pratinjau baris valid dan bermasalah',
  'Duplikat ambigu menunggu penentuan',
  'Pengulangan identitas sumber tidak menggandakan data',
  'Kunci ulang dengan berkas berbeda ditolak',
  'Perubahan membatalkan persetujuan lama',
  'Kegagalan commit memiliki batas dan retry jelas',
  'Saldo awal stok cocok dengan sumber disetujui',
  'Saldo awal piutang/utang/deposit/kas cocok',
  'Histori dan saldo awal tidak dihitung ganda',
  'Stok negatif lama tetap terlihat',
  'Izin dan perusahaan melindungi berkas/baris',
  'Jejak sumber sampai hasil dapat dipulihkan',
  'Aktivasi tertahan bila rekonsiliasi belum selesai',
  'Aktivasi resmi hanya sekali',
  'Sistem lama menjadi hanya baca',
  'Rollback tidak aman ditolak',
  'Pemulihan mencakup data, ledger, audit, berkas dan pemetaan',
];
const modules = {
  AUTH: 'Keamanan masuk',
  CTX: 'Konteks operasional',
  HOME: 'Dashboard',
  POS: 'Kasir',
  SAL: 'Penjualan',
  PAY: 'Pembayaran',
  REC: 'Piutang',
  INV: 'Stok',
  TRF: 'Transfer',
  PUR: 'Pembelian',
  PAYB: 'Utang pemasok',
  DLV: 'Pengiriman',
  RET: 'Retur',
  CSH: 'Kas harian',
  APR: 'Persetujuan',
  MST: 'Data induk',
  ADM: 'Administrasi akses',
  RPT: 'Laporan',
  AUD: 'Audit dan rekonsiliasi',
};
function description(id) {
  if (id.startsWith('AC-GEN-')) return general[Number(id.split('-').at(-1)) - 1];
  if (id.startsWith('PUB-AC-')) return publicDescriptions[Number(id.split('-').at(-1)) - 1];
  if (id.startsWith('MIG-AC-')) return migrationDescriptions[Number(id.split('-').at(-1)) - 1];
  if (id.startsWith('TECH-AC-AUTH-'))
    return `Keamanan session dan token: skenario ${Number(id.split('-').at(-1))}`;
  if (id.startsWith('TECH-AC-HOST-'))
    return `Pemetaan hostname tepercaya: skenario ${Number(id.split('-').at(-1))}`;
  if (id.startsWith('TECH-AC-PUB-'))
    return `Penerbitan berizin: skenario ${Number(id.split('-').at(-1))}`;
  if (id.startsWith('AC-GATE-')) return `Gerbang penerimaan akhir ${Number(id.split('-').at(-1))}`;
  const parts = id.split('-');
  if (parts[1] === 'CMD')
    return `Perintah ${parts[2]}: ${['komit sah dan atomik', 'penolakan tanpa dampak', 'versi lama ditolak', 'retry tidak menggandakan'][Number(parts[3]) - 1]}`;
  return `${modules[parts[1]] ?? 'Sistem'} ${parts[2]}: ${['tampilan berizin', 'batas izin dan scope', 'alur utama', 'validasi dan pengecualian', 'konflik, retry dan histori', 'responsif dan aksesibilitas'][Number(parts[3]) - 1]}`;
}

function disposition(id, refs) {
  if (/^PUB-AC-/.test(id))
    return {
      status: 'Sedang dikerjakan',
      boundary:
        'Alur baca katalog sudah dibuat dan diuji dengan browser/API/PostgreSQL sintetis. Publikasi admin, SHOW_PRICE, gambar/peta/promo dan kebijakan stok belum diterima. Bukti terbaru: evidence/local-completion/public-read-verification.md.',
    };
  const finished = /^(AC-(AUTH|CTX|ADM|APR)-|AC-CMD-14-|TECH-AC-(AUTH|HOST)-)/.test(id);
  if (finished && refs.some((ref) => /^pass$/i.test(ref.result)))
    return {
      status: 'Selesai diuji',
      boundary:
        'Bukti historis slice yang diterima; bukan UAT baru atau sign-off versi lokal penuh.',
    };
  if (
    /^(AC-(GEN|GATE)-|AC-MST-01-|AC-(INV|TRF|PUR|AUD)-|AC-CMD-(05|06|07|08)-|AC-MST-02-)/.test(id)
  )
    return {
      status: 'Sedang dikerjakan',
      boundary:
        'Fondasi/irisan existing tersedia; klausa lintas modul atau pembuktian end-to-end penuh belum ditutup.',
    };
  if (/^(AC-(POS|SAL|PAY|REC|PAYB|CSH)-|AC-CMD-(01|02|03|04|09|13)-)/.test(id))
    return {
      status: 'Tertahan keputusan',
      boundary:
        'Modul transaksi belum tersedia. Kontrak harga manual, pajak/pembulatan, konfigurasi uang/kas belum lengkap; draf independen boleh dilanjutkan.',
    };
  return {
    status: 'Belum dimulai',
    boundary: 'Tidak ditemukan implementasi alur penuh dan bukti kelulusan lokal untuk ID ini.',
  };
}
const criteria = [],
  requirements = [],
  hashes = {};
for (const file of sources) {
  const text = readFileSync(join(root, file), 'utf8');
  hashes[file] = createHash('sha256').update(text).digest('hex');
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (!/^\|\s*(?:AC-|PUB-AC-|MIG-AC-|TECH-AC-|PRD-|PUB-FR-)/.test(line)) continue;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim().replaceAll('`', ''));
    const id = cells[0];
    if (!/^(?:AC|PUB-AC|MIG-AC|TECH-AC|PRD|PUB-FR)-[A-Z0-9-]+$/.test(id))
      throw new Error(`ID tidak sah pada ${file}:${index + 1}`);
    const source = { file, line: index + 1 };
    if (/^(PRD|PUB-FR)-/.test(id)) requirements.push({ id, requirement: cells[1], source });
    else {
      const refs = evidence.get(id) ?? [];
      criteria.push({
        id,
        kind: id.startsWith('AC-GATE-') ? 'Gerbang' : 'Kriteria',
        priority: /^P[012]$/.test(cells[1]) ? cells[1] : null,
        description: description(id),
        ...disposition(id, refs),
        evidence: refs,
        source,
      });
    }
  }
}
if (new Set(criteria.map((row) => row.id)).size !== criteria.length)
  throw new Error('ID penerimaan ganda.');
if (
  criteria.length !== 315 ||
  criteria.filter((row) => row.source.file === sources[0] && row.kind === 'Kriteria').length !== 242
)
  throw new Error('Jumlah kontrak berubah; tinjau pemetaan sebelum memperbarui inventaris.');
const counts = Object.fromEntries(
  ['Selesai diuji', 'Sedang dikerjakan', 'Tertahan keputusan', 'Belum dimulai'].map((status) => [
    status,
    criteria.filter((row) => row.status === status).length,
  ]),
);
const directory = join(root, 'evidence', 'local-completion');
mkdirSync(directory, { recursive: true });
writeFileSync(
  join(directory, 'acceptance-inventory.json'),
  `${JSON.stringify(
    {
      schema_version: 1,
      date: '2026-10-11',
      method:
        '315 ID diekstrak dari tabel kontrak. Status bukan persentase produk. PASS scoped/historis tidak otomatis menutup klausa transaksi lintas modul.',
      source_sha256: hashes,
      counts,
      criteria,
      requirements,
    },
    null,
    2,
  )}\n`,
);
const report = [
  '# Daftar penerimaan lokal TB Putra SR',
  '',
  'Tanggal 11 Oktober 2026. **Versi lokal penuh belum selesai.** Daftar ini mencakup 242 kriteria baseline, 18 gerbang, 16 katalog publik, 20 migrasi/pemulihan, dan 19 addendum teknis. Sebanyak 81 requirement PRD dan 12 requirement publik ditautkan dalam JSON.',
  '',
  'Status "Selesai diuji" berarti bukti slice historis yang diterima. Bukti native baru, browser dengan fixture, dan alur browser yang memakai backend nyata harus dibedakan. Kriteria gabungan dan gerbang tetap terbuka sampai semua klausanya terbukti. Hitungan bukan persentase penyelesaian produk.',
  '',
  '| Status | Jumlah ID |',
  '|---|---:|',
  ...Object.entries(counts).map(([status, count]) => `| ${status} | ${count} |`),
  '',
  '| ID | Yang diperiksa | Status | Sumber |',
  '|---|---|---|---|',
  ...criteria.map(
    (row) =>
      `| ${row.id} | ${row.description} | ${row.status} | [Kontrak](../../${encodeURI(row.source.file)}#L${row.source.line}) |`,
  ),
  '',
  'Batas per ID, clause evidence asli, SHA-256 kontrak, dan requirement tersedia dalam [JSON](acceptance-inventory.json). Pemetaan F4 dan Customer mengikuti laporan parsial, sehingga kriteria gabungan tidak ditandai selesai.',
  '',
  'Regenerasi: `node tools/local-review/acceptance-inventory.mjs`. Tidak membaca .env, database, data usaha atau rahasia; tidak menulis dokumen LOCKED.',
  '',
].join('\n');
writeFileSync(join(directory, 'acceptance-inventory.md'), report);
console.log(
  JSON.stringify({
    criteria: criteria.length,
    requirements: requirements.length,
    counts,
    output: directory,
  }),
);
