-- Keputusan Owner 2026-11-19 (SETUP-02, temuan DEMO-B3a): metode bayar toko (Tunai, Transfer bank,
-- QRIS statis, Kredit/tempo) dibuat lewat menu, mengikuti Lock API `POST /payment-methods`
-- (modul `master.payment_method`). Hanya menambah katalog izin; tidak ada grant otomatis ke peran.
INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000922','master.payment_method.create','master.payment_method','create','Tambah metode bayar perusahaan',true)
ON CONFLICT(code) DO NOTHING;
