-- SIP-06a (keputusan Owner 2026-11-14): modul pembayaran/kas terdaftar mengikuti aktivasi
-- penjualan. Izin yang dipakai controller-nya masuk katalog resmi; tanpa grant otomatis.
INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000901','payment.receipt.read','payment.receipt','read','Baca struk pembayaran dalam scope',false),
('5a1e0000-0000-4000-8000-000000000902','payment.receipt.create','payment.receipt','create','Buat draf struk pembayaran',true),
('5a1e0000-0000-4000-8000-000000000903','payment.receipt.post','payment.receipt','post','Posting pembayaran: kas, alokasi faktur, piutang',true),
('5a1e0000-0000-4000-8000-000000000904','master.bank.read','master.bank','read','Baca daftar referensi bank',false),
('5a1e0000-0000-4000-8000-000000000905','master.payment_method.read','master.payment_method','read','Baca metode pembayaran',false)
ON CONFLICT(code) DO NOTHING;
