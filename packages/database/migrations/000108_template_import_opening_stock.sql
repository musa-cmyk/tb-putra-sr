-- IMP-03 (Owner 2026-12-08): opening stock from the store's stok-awal.csv template.
-- Each row posts one OPENING_BALANCE through the inventory ledger service (canonical ledger, balance
-- projection, weighted-average cost). The posting's own lineage (source_system TEMPLATE, external_id)
-- is the replay identity, so no external_identifiers row is needed. Additive: allowed values widen and
-- migration rows may point at the inventory posting they produced.
ALTER TABLE migration_batches DROP CONSTRAINT migration_batches_import_type_check;
ALTER TABLE migration_batches
  ADD CONSTRAINT migration_batches_import_type_check CHECK(
    (source_system='DEMO' AND import_type='PRODUCT_SKU')
    OR (source_system='TEMPLATE' AND import_type IN('CUSTOMER','PRODUCT','OPENING_STOCK')));
ALTER TABLE migration_mappings DROP CONSTRAINT migration_mappings_entity_type_check;
ALTER TABLE migration_mappings
  ADD CONSTRAINT migration_mappings_entity_type_check CHECK(entity_type IN('product_sku','customer','opening_stock'));
ALTER TABLE migration_rows DROP CONSTRAINT migration_rows_entity_type_check,
  DROP CONSTRAINT migration_rows_target_table_check;
ALTER TABLE migration_rows
  ADD CONSTRAINT migration_rows_entity_type_check CHECK(entity_type IN('product','sku','customer','opening_stock')),
  ADD CONSTRAINT migration_rows_target_table_check CHECK(target_table IN('products','product_skus','customers','inventory_postings'));

-- Entity/target pairing and same-company targets now include opening stock postings.
CREATE OR REPLACE FUNCTION guard_migration_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Migration evidence cannot be deleted' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME IN('migration_mappings','external_identifiers') AND TG_OP='UPDATE' THEN RAISE EXCEPTION 'Mapping evidence immutable' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='migration_batches' AND TG_OP='UPDATE' THEN
  IF (NEW.id,NEW.company_id,NEW.source_system,NEW.source_version,NEW.import_type,NEW.branch_id,NEW.created_at,NEW.created_by) IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.source_system,OLD.source_version,OLD.import_type,OLD.branch_id,OLD.created_at,OLD.created_by) OR NEW.version_no<>OLD.version_no+1 THEN RAISE EXCEPTION 'Batch immutable/version conflict' USING ERRCODE='23514'; END IF;
  IF OLD.status IN('RECONCILED','CANCELLED','SUPERSEDED') THEN RAISE EXCEPTION 'Terminal batch immutable' USING ERRCODE='23514'; END IF;
  IF NOT (
    (OLD.status='DRAFT' AND NEW.status IN('FILE_UPLOADED','CANCELLED')) OR
    (OLD.status IN('FILE_UPLOADED','MAPPED') AND NEW.status IN('FILE_UPLOADED','MAPPED','CANCELLED')) OR
    (OLD.status IN('MAPPED','FAILED') AND NEW.status='VALIDATING') OR
    (OLD.status='VALIDATING' AND NEW.status IN('VALIDATED','FAILED')) OR
    (OLD.status='VALIDATED' AND NEW.status IN('NEEDS_REVIEW','FILE_UPLOADED','MAPPED','CANCELLED')) OR
    (OLD.status='NEEDS_REVIEW' AND NEW.status IN('APPROVED','FILE_UPLOADED','MAPPED','CANCELLED')) OR
    (OLD.status='APPROVED' AND NEW.status IN('COMMITTING','FILE_UPLOADED','MAPPED','CANCELLED')) OR
    (OLD.status='COMMITTING' AND NEW.status='COMMITTED') OR
    (OLD.status='COMMITTED' AND NEW.status='RECONCILING') OR
    (OLD.status='RECONCILING' AND NEW.status='RECONCILED') OR
    (OLD.status='FAILED' AND NEW.status IN('FILE_UPLOADED','MAPPED','CANCELLED'))
  ) THEN RAISE EXCEPTION 'Invalid migration state transition' USING ERRCODE='23514'; END IF;
  IF NEW.file_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM migration_files WHERE id=NEW.file_id AND company_id=NEW.company_id AND migration_batch_id=NEW.id) THEN RAISE EXCEPTION 'File belongs to another batch' USING ERRCODE='23503'; END IF;
  IF OLD.status IN('COMMITTED','RECONCILING') AND ((NEW.file_id,NEW.mapping_id,NEW.approved_snapshot_json,NEW.committed_at) IS DISTINCT FROM (OLD.file_id,OLD.mapping_id,OLD.approved_snapshot_json,OLD.committed_at) OR NEW.status NOT IN('RECONCILING','RECONCILED')) THEN RAISE EXCEPTION 'Committed batch immutable' USING ERRCODE='23514'; END IF;
 END IF;
 IF TG_TABLE_NAME='migration_files' AND TG_OP='UPDATE' THEN
  IF NOT ((OLD.scan_status='UPLOADING' AND NEW.scan_status='QUARANTINED') OR (OLD.scan_status IN('QUARANTINED','UNAVAILABLE') AND NEW.scan_status IN('CLEAN','REJECTED','UNAVAILABLE')) OR (OLD.scan_status='CLEAN' AND NEW.scan_status='CLEAN' AND NEW.attachment_id IS NOT DISTINCT FROM OLD.attachment_id)) THEN RAISE EXCEPTION 'Invalid scan state transition' USING ERRCODE='23514'; END IF;
  IF (NEW.id,NEW.company_id,NEW.migration_batch_id,NEW.original_name,NEW.media_type,NEW.sha256,NEW.byte_size,NEW.storage_key,NEW.schema_version,NEW.created_at,NEW.created_by) IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.migration_batch_id,OLD.original_name,OLD.media_type,OLD.sha256,OLD.byte_size,OLD.storage_key,OLD.schema_version,OLD.created_at,OLD.created_by) OR NEW.version_no<>OLD.version_no+1 OR (OLD.scan_evidence_json IS NOT NULL AND NEW.scan_evidence_json IS DISTINCT FROM OLD.scan_evidence_json) THEN RAISE EXCEPTION 'File evidence immutable' USING ERRCODE='23514'; END IF;
 END IF;
 IF TG_TABLE_NAME='migration_rows' AND TG_OP='UPDATE' THEN
  IF NEW.version_no<>OLD.version_no+1 OR (NEW.created_at,NEW.created_by,NEW.source_system,NEW.source_version) IS DISTINCT FROM (OLD.created_at,OLD.created_by,OLD.source_system,OLD.source_version) THEN RAISE EXCEPTION 'Row version/provenance immutable' USING ERRCODE='23514'; END IF;
  IF (NEW.id,NEW.company_id,NEW.batch_id,NEW.file_id,NEW.row_ref,NEW.entity_type,NEW.source_record_id,NEW.source_hash,NEW.raw_json,NEW.normalized_json,NEW.mapping_version,NEW.transform_version) IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.batch_id,OLD.file_id,OLD.row_ref,OLD.entity_type,OLD.source_record_id,OLD.source_hash,OLD.raw_json,OLD.normalized_json,OLD.mapping_version,OLD.transform_version) OR OLD.validation_status IN('COMMITTED','REPLAYED') THEN RAISE EXCEPTION 'Raw/committed row immutable' USING ERRCODE='23514'; END IF;
 END IF;
 IF TG_TABLE_NAME IN('migration_rows','external_identifiers') THEN
  IF NEW.target_table IS NOT NULL AND NOT ((NEW.entity_type='product' AND NEW.target_table='products')
      OR (NEW.entity_type='sku' AND NEW.target_table='product_skus')
      OR (NEW.entity_type='customer' AND NEW.target_table='customers')
      OR (NEW.entity_type='opening_stock' AND NEW.target_table='inventory_postings' AND TG_TABLE_NAME='migration_rows')) THEN RAISE EXCEPTION 'Target entity mismatch' USING ERRCODE='23514'; END IF;
  IF NEW.target_id IS NOT NULL AND ((NEW.target_table='products' AND NOT EXISTS(SELECT 1 FROM products WHERE company_id=NEW.company_id AND id=NEW.target_id))
      OR (NEW.target_table='product_skus' AND NOT EXISTS(SELECT 1 FROM product_skus WHERE company_id=NEW.company_id AND id=NEW.target_id))
      OR (NEW.target_table='customers' AND NOT EXISTS(SELECT 1 FROM customers WHERE company_id=NEW.company_id AND id=NEW.target_id))
      OR (NEW.target_table='inventory_postings' AND NOT EXISTS(SELECT 1 FROM inventory_postings WHERE company_id=NEW.company_id AND id=NEW.target_id))) THEN RAISE EXCEPTION 'Cross-company target' USING ERRCODE='23503'; END IF;
 END IF;
 IF TG_TABLE_NAME='migration_rows' THEN
  IF NOT EXISTS(SELECT 1 FROM migration_files WHERE id=NEW.file_id AND company_id=NEW.company_id AND migration_batch_id=NEW.batch_id AND scan_status='CLEAN') THEN RAISE EXCEPTION 'Staging requires scanned file of same batch' USING ERRCODE='23503'; END IF;
 END IF;
 RETURN NEW;
END; $$;
