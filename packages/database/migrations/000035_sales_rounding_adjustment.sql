-- L024-WR-01, owner-approved 2026-10-14. Tidak membuat data/konfigurasi DEMO.
-- DEFAULT 0 mempertahankan nominal dan persamaan dokumen lama, tanpa UPDATE.
ALTER TABLE sales_orders ADD COLUMN rounding_adjustment numeric(19,2) NOT NULL DEFAULT 0;
ALTER TABLE sales_orders DROP CONSTRAINT sales_orders_check;
ALTER TABLE sales_orders ADD CONSTRAINT sales_orders_total_with_rounding_check
  CHECK (grand_total = subtotal - discount_total + tax_total + fee_total + rounding_adjustment);
COMMENT ON COLUMN sales_orders.rounding_adjustment IS
  'L024-WR-01: signed server-calculated rounding difference; not tax, discount, or fee';
-- Guard immutable identity/state/posted history dari 000031 tetap aktif.
-- Pajak usaha, metode pembulatan usaha dan writer tidak diaktifkan oleh migrasi.
