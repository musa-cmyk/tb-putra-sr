-- Keputusan Owner 2026-11-17 (LOC-01, temuan DEMO-B5): gudang baru bisa diberi lokasi stok
-- ("rak") lewat menu, mengikuti pola master 05-api §5 `stock-locations` / `admin.stock_location`.
-- Hanya menambah katalog izin; tidak ada grant otomatis ke peran mana pun.
INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000918','admin.stock_location.read','admin.stock_location','read','Lihat lokasi stok (rak) gudang dalam scope',false),
('5a1e0000-0000-4000-8000-000000000919','admin.stock_location.create','admin.stock_location','create','Tambah lokasi stok (rak) di gudang dalam scope',true),
('5a1e0000-0000-4000-8000-000000000920','admin.stock_location.update','admin.stock_location','update','Ubah nama/status jual lokasi stok dalam scope',true),
('5a1e0000-0000-4000-8000-000000000921','admin.stock_location.deactivate','admin.stock_location','deactivate','Nonaktifkan lokasi stok kosong dalam scope',true)
ON CONFLICT(code) DO NOTHING;
