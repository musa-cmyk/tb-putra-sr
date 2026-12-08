-- IMP-02 (Owner 2026-12-08): legacy products/SKUs/selling prices from the store's barang.csv template.
-- Only the allowed import type widens; the pipeline, evidence and guards of 000033/000106 are unchanged.
-- Products, SKUs and draft prices are written by the existing domain services. A price becomes
-- active only through its own F0-B approval (pricing_lineage_guard, unchanged); the Pemeriksa approves
-- the prices of an import together (Owner 2026-12-08: "sekali setuju untuk semua").
ALTER TABLE migration_batches DROP CONSTRAINT migration_batches_import_type_check;
ALTER TABLE migration_batches
  ADD CONSTRAINT migration_batches_import_type_check CHECK(
    (source_system='DEMO' AND import_type='PRODUCT_SKU')
    OR (source_system='TEMPLATE' AND import_type IN('CUSTOMER','PRODUCT')));
