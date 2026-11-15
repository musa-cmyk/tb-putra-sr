-- Keputusan Owner 2026-11-15 (perbaikan izin hilang): endpoint dan layanan berikut sudah memakai
-- kode izin ini, tetapi kodenya belum ada di katalog resmi sehingga tidak ada peran yang bisa
-- menerimanya. Hanya menambah katalog; tidak ada grant otomatis ke peran mana pun.
INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000906','admin.document_sequence.create','admin.document_sequence','create','Ajukan penomoran dokumen (mis. nomor struk) lewat persetujuan',true),
('5a1e0000-0000-4000-8000-000000000907','master.payment_method.update','master.payment_method','update','Ajukan perubahan metode bayar dan konteks kas loket lewat persetujuan',true),
('5a1e0000-0000-4000-8000-000000000908','admin.branch.update','admin.branch','update','Ubah nama cabang lewat persetujuan',true),
('5a1e0000-0000-4000-8000-000000000909','admin.warehouse.update','admin.warehouse','update','Ubah nama gudang lewat persetujuan',true),
('5a1e0000-0000-4000-8000-000000000910','admin.counter.update','admin.counter','update','Ubah nama loket lewat persetujuan',true),
('5a1e0000-0000-4000-8000-000000000911','attachment.create','attachment','create','Unggah lampiran dokumen',true),
('5a1e0000-0000-4000-8000-000000000912','attachment.read','attachment','read','Baca/unduh lampiran dokumen dalam scope',true),
('5a1e0000-0000-4000-8000-000000000913','delivery.order.read','delivery.order','read','Baca surat jalan dalam scope',false),
('5a1e0000-0000-4000-8000-000000000914','finance.receivable.read','finance.receivable','read','Baca piutang pelanggan dalam scope',true),
('5a1e0000-0000-4000-8000-000000000915','reconciliation.read','reconciliation','read','Baca hasil rekonsiliasi',false),
('5a1e0000-0000-4000-8000-000000000916','report.generate','report','generate','Buat laporan',false),
('5a1e0000-0000-4000-8000-000000000917','report.read','report','read','Baca dan unduh laporan dalam scope',false)
ON CONFLICT(code) DO NOTHING;
