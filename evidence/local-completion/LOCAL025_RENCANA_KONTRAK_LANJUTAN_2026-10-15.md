# LOCAL025 — pemeriksaan kontrak dan rencana lanjutan

15 Oktober 2026. **Rencana belum diimplementasikan; bukan amendment aktif atau keputusan usaha baru.** Pemeriksaan hanya membaca dokumen/source/metadata dan membuat catatan kecil ini. Tidak ada build, browser, database/container baru, migrasi, grant, penghapusan, push, merge, deploy atau perubahan UAT. Progres tetap 53%; LOCAL025 bobot5/faktor0. Semua hasil dan arsip bagian1–4 dipertahankan.

## Persetujuan yang sudah berlaku

L025-RSV-01/CRD-01 menyetujui ON_CONFIRM dan intent CASH/CREDIT tersimpan. Sesudah itu terdapat **balasan langsung Bos pada elicitation** `call_0c6c5c344f844ae1a871cc93d4550795`, item0: **“Setujui demo tanpa expiry otomatis; lepas lewat pembatalan pesanan”**. Sumber tersebut dicatat pada [L025-RSV-02](../../00-governance/LOCAL025_MANUAL_RELEASE_DEMO_OWNER_DECISION_2026-10-15.md). Ini persetujuan tambahan khusus demo sintetis MANUAL_RELEASE, bukan inferensi dari expires_at nullable dan bukan default usaha. Tidak perlu ditanyakan ulang.

Permintaan menaikkan batas pertumbuhan D6→7GiB sudah disampaikan parent kepada Bos dan **masih menunggu jawaban**. Tidak ada persetujuan yang diasumsikan. Kampanye berat tetap ditahan.

## Acuan dan batas paket

- PRD-SAL-003/004/005, BR-02.12, BR-03.01..12, BR-05.05/06/12, CMD-01/02, SAL-04/05/06; AC-CMD-02-01..04 serta bagian konfirmasi AC-SAL-02.
- Technical Contract Addendum **DEC-001**: confirm DRAFT/RETURNED menghasilkan CONFIRMED atau persisted PENDING_APPROVAL. **DEC-002**: RETURN pada approval order memindahkan request dan order ke RETURNED secara atomik; SAL-04 mengedit, SAL-05 mengonfirmasi ulang. **DEC-010** memisahkan status order dari label fulfillment/retur.
- F0B-ADAPTER-001, F4-DEC-004 dan port projectReturnedOutcome existing. F0-B core tidak perlu diubah untuk RETURN yang kontrak subjeknya sudah mewajibkan proyeksi. Pengecualian staleSubjectOutcomes milik public_site tidak boleh diperluas ke Sales.
- Lock Database customer_credit_profiles dan receivable_ledger; Lock API finance.customer_credit untuk profil kredit. K-PRC-01/02, SB-01..06 dan ATT tetap berlaku; profil pajak/rounding DEMO LOCAL024 yang sudah disetujui tetap khusus latihan.

LOCAL025 menerima konfirmasi, evaluasi harga/otorisasi/stok/kredit, transisi serta bukti atomik/replay. POST/invoice adalah LOCAL026; pembayaran LOCAL028; saldo/aging/deposit lengkap LOCAL029; Daily Cash LOCAL031; dispatch/POD/COD LOCAL032; retur LOCAL033; backup/restore menyeluruh LOCAL041. Fondasi baca exposure yang diperlukan LOCAL025 boleh memakai bagian terbatas LOCAL018/029, tanpa menunggu seluruh UI/payment/settlement selesai.

## Temuan source yang membatasi irisan sekarang

| Topik | Fakta source saat diperiksa | Implikasi |
|---|---|---|
| CASH pelanggan terdaftar | sales-confirm.service.ts menolak customer_id non-null; guard header migration44 juga membatasi walk-in. Dua port resolver Sales mengisi customer_id/customer_type_id NULL | Gap implementasi/customer-price binding; bukan kewajiban AR untuk CASH |
| Harga pelanggan | Selector canonical sudah mendukung customer contract, customer type, branch, global; migration28 menjaga lineage kontrak dan approval | Sambungkan selector yang sama, jangan membuat mesin harga lain atau meminta izin Master kepada kasir |
| Writer pelanggan | Writer dapat memakai customer melalui jalur Master-authorized, tetapi Sales-only grant masih walk-in | Perlu perluasan kontrak teknis irisan internal yang terikat order/context, tidak memperluas endpoint/grant Master |
| RETURNED | Enum DB31 sudah ada, tetapi writer/update, lookup grant dan manual-binding helper masih DRAFT-only. Belum ada alur approval order yang menghasilkan RETURNED | Menambahkan tes yang menyuntik status SQL tidak membuktikan DEC-002 |
| Approval CMD02 | sales.manual_price/apply adalah proposal harga terpisah; confirm menerima penerapan yang sudah sah, tetapi menahan proposal pending. Belum membuat PENDING_APPROVAL order | Alur yang diterima LOCAL023 tidak boleh diam-diam disamakan dengan penerimaan seluruh CMD02 |
| Profil/exposure | Migration24 menyimpan default_payment_term_days dan customer_types.credit_allowed; pemeriksaan berkas migrasi1–44 tidak menemukan CREATE TABLE customer_credit_profiles, receivable_ledger, sales_invoices atau payment_allocations | Term pada master bukan profil kredit lengkap dan ketiadaan sumber bukan exposure0 |
| Perubahan sumber bersamaan | Ada SERIALIZABLE, OCC, grant terikat transaksi, revalidasi material, lock harga/stok/policy. Race stok Sales/transfer sudah dibuktikan | Bukti race perubahan harga/unit/customer/config saat confirm masih perlu ditambah; inspeksi source tidak menggantikan uji |

## Langkah berikut yang sudah mempunyai dasar

### A. CASH pelanggan terdaftar — prioritas pertama setelah kapasitas pengujian tersedia

1. Tulis kontrak implementasi additive untuk memperluas irisan demo dari walk-in ke customer aktif satu company. CASH tidak mensyaratkan credit_allowed, profil kredit, piutang, pembayaran atau sesi kas aktif untuk confirm. Customer inactive/deleted tetap ditolak; izin/context/Sales read/confirm terbaru dan seluruh scope line tetap wajib.
2. Ikat customer/type/version pada grant server dari order terkunci. Teruskan konteks itu ke selector pricing canonical yang sudah ada. Pertahankan tier/specificity, penolakan ambigu, snapshot serta privasi minimum/cost/approval. Jangan mengambil tipe/limit/exposure tepercaya dari body klien. Endpoint Master existing tetap berizin seperti semula.
3. Perluas writer/read/manual reevaluation yang terpengaruh secara konsisten. Customer diganti melalui SAL-04 dengan versi baru; penerapan manual lama tidak otomatis menjadi otoritas baru. Jangan mengubah profil/kontrak harga sebagai efek confirm.
4. Tambah migration berikutnya setelah cek pekerjaan paralel, bukan mengedit migration40–44 yang sudah diuji. Longgarkan hanya batas demo customer pada witness yang benar; pertahankan CASH, NOT_STARTED, belum POST, versi, sumber harga dan efek atomik. Jangan menyentuh UAT.
5. Bukti terarah: kontrak customer mengalahkan tier lain; fallback sah; konflik setara menolak; customer/type/kontrak berubah/nonaktif; CASH dengan credit_allowed false tetap dapat memakai jalur CASH; permission/scope/session/DENY; replay/rollback; UI baca ulang. Fee/pajak usaha baru tidak dibuka.

Tidak ada keputusan nominal atau tempo usaha yang diperlukan untuk A. Izin pembangunan/pengujian lokal dan aturan customer/pricing sudah ada; detail pemetaan grant/DTO adalah pekerjaan teknis, bukan alasan meminta tambahan hak Master atau mengulang persetujuan Bos.

### B. Perubahan sumber saat confirm — dapat dirancang sekarang, uji setelah izin penyimpanan selesai

- Gunakan dua koneksi dan barrier deterministik, bukan harapan timing/sleep. Uji perubahan harga/aktivasi/supersession, unit efektif, customer/type/contract serta aktivasi/deaktivasi konfigurasi reservasi sebelum dan selama confirm.
- Hasil harus satu snapshot canonical yang sah pada waktu server yang dideklarasikan, atau penolakan konflik/dependency tanpa efek parsial. Tidak boleh menggabungkan versi sumber yang berbeda, mengubah harga diam-diam atau mengembalikan error500 akibat benturan yang semestinya konflik terkontrol.
- Tinjau urutan lock order/customer/policy/harga/stok. Pada policy reservasi terlihat jalur resolve mengambil company lock sebelum policy row, sedangkan adapter membaca/mengunci policy row sebelum validateActivation mengambil company lock. Ini **risiko inversi lock dari inspeksi statis, belum reproduksi deadlock**. Rancang urutan konsisten dan tes dua arah pada adapter/layanan domain; bukan perubahan core F0-B.
- Reprice setelah konflik harus terkontrak: PATCH writer saat ini memakai order_at, sedangkan confirm memakai waktu server saat confirm. Jangan mengubah tanggal bisnis agar konflik hilang. Sediakan rancangan tinjau/refresh harga yang mempertahankan order_at, versi baru dan persetujuan manual baru bila diperlukan; pastikan tidak menyembunyikan perubahan dari pengguna.
- Pakai kembali bukti scanner/lampiran bagian2 untuk pipeline yang tidak berubah. Tambahkan hanya integrasi relevan pada konteks baru; tidak mewajibkan scan ulang seluruh format sebagai syarat tambahan.

### C. PENDING_APPROVAL, RETURNED dan reconfirm

1. Rumuskan adapter subjek Sales/order dan binding ke proposal harga yang sudah ada. Persetujuan harus mempunyai satu lineage canonical; jangan membuat approval kedua palsu, auto-approve request lain, impersonasi maker/checker atau memakai status UI sebagai izin.
2. Confirm yang memerlukan approval harus dapat menyimpan PENDING_APPROVAL dan referensi request atomik sesuai DEC-001. Jalur manual yang sudah disetujui sebelum confirm tetap valid dan tidak diubah diam-diam. Dokumen teknis harus menjelaskan binding expected version sebelum/sesudah perubahan status serta receipt per percobaan; witness CONFIRMED existing bersifat immutable dan unique per order.
3. RETURN menggunakan projectReturnedOutcome untuk subjek yang secara eksplisit tunduk DEC-002: request dan order RETURNED satu transaksi, tanpa menerapkan harga atau mengaktifkan proposal. Request lama tetap terminal. Perluas SAL-04/grant/manual pada RETURNED yang sah; tidak mengubahnya diam-diam menjadi DRAFT. Reconfirm memakai request baru/supersedes dan revalidasi seluruh sumber.
4. Seluruh izin/role/scope/independensi tetap berasal dari policy canonical; tidak menambah grant nyata. Port authority untuk command checker harus benar-benar terikat operasi checker, bukan grant confirm milik maker yang dipalsukan.
5. Jangan membuat reservasi PENDING atau menahan barang sebelum kebijakan ON_CONFIRM menjadi efektif pada hasil komersial yang sah. Petakan titik validasi akhir/APPROVE dan status canonical secara tertulis sebelum kode; tidak mengubah persetujuan timing yang sudah ada.
6. Tes mencakup return nyata dari F0-B, edit/reconfirm, sumber berubah ketika menunggu, replay/versi, current checker DENY, rollback dan recovery. SQL fixture yang langsung mengganti status tidak diterima sebagai bukti alur ini.

DEC-001/002 adalah aturan yang sudah terkunci, bukan pertanyaan ulang kepada Bos. Namun penutupan order setelah outcome selain RETURN masih memerlukan kontrak domain yang lengkap; lihat gap G2. Bagian C tidak boleh diaktifkan dengan request terminal yang meninggalkan order tanpa jalan pemulihan sah.

### D. Fondasi profil dan exposure normal LOCAL018/029

1. Buat kontrak/schema profil canonical sesuai Lock Database, beserta permission namespace finance.customer_credit. Tidak ada default credit privilege, grant, limit positif, term atau status usaha yang di-seed. credit_status dan tipe entry ledger memerlukan pemetaan teknis eksplisit; kode yang tidak dikenal ditolak, bukan diartikan aktif.
2. Definisikan port baca exposure server dalam transaksi yang sama: customer/company, profil/versi, jumlah outstanding yang dapat ditelusuri ke ledger/invoice/posting, overdue dari due_date dan outstanding, status kelengkapan sumber, as-of serta lineage. Cache boleh dibandingkan/direkonsiliasi, tidak menggantikan sumber canonical.
3. Schema ledger harus mempertahankan common LEDGER, posting/sequence unik, hubungan invoice/alokasi, amount_delta exact dan immutability. Jangan membuat tabel nominal sementara tanpa referensi canonical hanya supaya provider tampak siap. Menyiapkan schema/reader ini tidak mengklaim seluruh command pembayaran/posting selesai.
4. Missing schema/provider, profil tidak valid, sumber tidak lengkap atau tidak dapat direkonsiliasi menghasilkan dependency/penolakan. Nol hanya sah bila reader benar-benar membuktikan nol dari sumber canonical lengkap dalam fixture baru yang terverifikasi; bukan nilai pengganti saat implementasi belum ada. Tidak mengisi saldo usaha atau opening UAT.
5. CREDIT normal memerlukan customer/profile/term/limit sah, perhitungan exposure yang tidak menghitung kewajiban ganda (klarifikasi G1), dan kebijakan lengkap. Nilai fixture sintetis eksplisit bukan default usaha. Kebutuhan transaksi baru dibandingkan dengan limit; draft/confirmed-unposted tidak otomatis ditambahkan sebagai piutang atau “reservasi limit” baru. Validasi ulang saat POST adalah tanggung jawab LOCAL026 kelak.
6. Pisahkan sumber financial model/reader yang diperlukan confirm dari UI/metode bank/payment allocation/settlement/aging lengkap. Belum ada keputusan yang membolehkan override atau grace usaha; komponen tersebut tetap tertutup sampai terkonfigurasi sesuai keputusan G3/G4.

## Gap keputusan yang benar-benar belum jelas

| ID | Gap dan dampak | Pilihan dan rekomendasi, belum diterapkan |
|---|---|---|
| G1 — definisi exposure tanpa hitung ganda | BR-03.08 menyebut outstanding receivables + posted credit sale belum settled. CMD03 sekaligus menulis receivable_ledger untuk sale kredit; workflow Payment menyebut outstanding + kredit baru. Satu invoice dapat terwakili di dua sumber. Menjumlahkannya mentah dapat menggandakan utang dan menolak pelanggan yang sebenarnya masih layak | **Rekomendasi klarifikasi Finance:** satu kewajiban dihitung sekali melalui sumber canonical/lineage; posted sale yang sudah terwakili ledger menjadi pemeriksaan konsistensi, bukan penambahan kedua. Alternatif hanya boleh bila bisnis memang mendefinisikan dua komponen yang berbeda dan saling eksklusif. Ini klarifikasi kontrak, bukan pilihan angka/saldo. Jangan menerapkan interpretasi diam-diam bila acuan lain belum menyelesaikannya |
| G2 — order setelah request REJECT/CANCEL/EXPIRED | DEC002 menyelesaikan RETURN. F0-B membuat outcome terminal lain tanpa efek subjek, sedangkan SAL04/05 tidak menerima PENDING_APPROVAL dan SAL08 lama tidak mencantumkan state itu. Jalur baru dapat membuat order menunggu tanpa command revisi/batal yang sah | **Rekomendasi:** kontrak additive command Sales eksplisit setelah request terminal, supaya staf memilih revisi menuju RETURNED atau batal menuju CANCELLED dengan izin/scope/versi/reason; request lama tetap immutable. Alternatif proyeksi otomatis memerlukan mapping tiap outcome dan kontrak runtime tambahan. Sementara belum diputuskan, tahan aktivasi jalur terdampak; tidak menambah hook core F0-B atau memakai pengecualian stale publik |
| G3 — overdue policy | BR-03.10 menandai BLOCK/WARN serta grace sebagai CONFIG; BR-03.12 masih meminta konfirmasi parameter. Rekomendasi BLOCK dalam dokumen bukan keputusan usaha yang sudah sah | Untuk jalur overdue yang hendak dibuka, Bos/Finance memilih BLOCK atau WARN serta grace. **Rekomendasi sementara:** tetap tutup jalur yang membutuhkan konfigurasi tersebut, lanjutkan fondasi reader dan CASH; jangan menetapkan nilai grace/default. Ini tidak perlu menghambat A/B |
| G4 — credit override | BR-03.11 mewajibkan amount limit, expiry, approver, reason dan scope customer/branch; angka/role usaha belum ditentukan | **Rekomendasi:** override tetap tidak tersedia pada irisan normal. Bila hendak dibuka, mintakan konfigurasi lengkap tersebut. Tidak meminta angka/role sebelum fitur ini memang akan dikerjakan; tidak perlu override untuk skenario kredit normal yang memenuhi limit |

Pertanyaan G1/G2 perlu dibawa sebagai usulan terbatas yang konkret ketika implementasi terkait siap. G3/G4 adalah konfigurasi usaha yang memang belum ditetapkan, bukan permintaan untuk mengarang contoh usaha. Tidak ada keputusan baru untuk metode pembayaran, cash session, costing atau dispatch yang menjadi prasyarat tambahan penutupan confirm LOCAL025.

## Rencana urutan dan kapasitas

Urutan paling aman: **A CASH pelanggan terdaftar → B race perubahan sumber → C approval/RETURNED setelah G2 jelas → D fondasi exposure/profil, lalu CREDIT normal setelah kontrak/sumber/config wajib lengkap**. Pembacaan kontrak dan rancangan data/interface ringan dapat berjalan selama menunggu kapasitas; source/migration dan kampanye berikutnya harus mempunyai baseline sendiri agar manifest bagian4 tetap menjadi riwayat yang valid.

Pengukuran baca-saja 16:51:28UTC: C24,596GiB, D12,382GiB kosong fisik. D baseline19.466.752.000 byte, batas pertumbuhan6GiB, sisa270.536.704 byte ≈258,004MiB; ini bukan total ruang kosong. Addendum MIGRATION_DEMO_PRODUCT_SKU v1.0 §Kapasitas/batas sumber daya baris48 dan demo-resource-guard.ts adalah asal budget yang dipertahankan secara konservatif, bukan batas kerusakan hardware. Observasi build212,47MiB + browser78,58MiB ≈291MiB sebelum cadangan; kampanye gabungan baru belum muat dengan aman. Native/HTTP terakhir mengubah free D sekitar0,02MiB, tetapi tidak menjamin kebutuhan C/D kampanye baru. Tidak mereset baseline atau menghitung ruang bebas host sebagai jatah baru.

Izin pertumbuhan D6→7GiB sudah ditanyakan parent dan masih pending. Tidak ada kampanye berat baru, tidak menurunkan guard, menghapus/memindahkan bukti atau memakai volume aktif. Sebelum pelaksanaan kelak, ukur ulang kapasitas dan estimasikan source/build/browser/output secara kumulatif.

## Bukti pemeriksaan ini

Pemeriksaan source/doc, perhitungan kapasitas dan hash saja; tidak ada tes baru dan tidak ada klaim perbaikan implementasi. Manifest bagian4: 40 source +39 bukti diperiksa cocok sebelum catatan ini ditulis. HEAD tetap bcbb2e02062bd32e87914fe893d98ec59ae14780, staging kosong saat diperiksa. Catatan ini berdiri sendiri dan tidak mengubah laporan, rubrik, source atau bukti bagian1–4.
