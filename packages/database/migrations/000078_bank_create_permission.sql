-- Keputusan Owner 2026-11-22 (NC-02, PAY-NC-01a): rekening bank tujuan transfer ditambahkan Pemilik
-- lewat menu, mengikuti Lock API `POST /banks` (modul `master.bank`). Nomor rekening disimpan
-- tersamar (`account_no_masked`). Hanya menambah katalog izin; tidak ada grant otomatis ke peran.
INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000925','master.bank.create','master.bank','create','Tambah rekening bank tujuan transfer',true)
ON CONFLICT(code) DO NOTHING;
