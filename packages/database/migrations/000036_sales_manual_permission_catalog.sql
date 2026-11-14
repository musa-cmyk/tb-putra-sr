-- SB-02 owner-approved 2026-10-15: tiga identitas hak, TANPA grant ke role/user.
-- Conflict gagal aman; tidak menimpa kode/pemetaan permission yang sudah ada.
INSERT INTO permissions(id,code,module,action,description,sensitive,created_by,updated_by)
VALUES
 ('d2a10000-0000-4000-8000-000000000001','sales.price.override','sales.price','override','Prasyarat perubahan harga Sales; limit/reason/approval tetap wajib',true,NULL,NULL),
 ('d2a10000-0000-4000-8000-000000000002','pricing.manual_limit.manage','pricing.manual_limit','manage','Prasyarat pengelolaan batas nominal harga/diskon; bukan hak override/checker',true,NULL,NULL),
 ('d2a10000-0000-4000-8000-000000000003','sales.price.below_minimum.approve','sales.price.below_minimum','approve','Prasyarat checker harga bawah minimum; independensi dan F0-B tetap wajib',true,NULL,NULL);
-- Tidak ada INSERT/UPDATE user_roles,role_permissions,user_scopes,role_scopes,
-- konfigurasi limit, reason, approval policy, data usaha atau akun DEMO.
