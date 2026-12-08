-- IMP-01 (Owner 2026-12-08: build the legacy import now, client data later; MCA-v1.0 sections 4-12).
-- The migration pipeline of 000033 (DEMO, JSON, Product/SKU, ClamAV evidence, external storage) is
-- extended with an approved structured file source: source_system TEMPLATE = the store's own CSV
-- templates. A TEMPLATE file is a UTF-8 CSV kept privately in the database (migration_file_contents,
-- immutable, hash-checked); its scan evidence is a strict text inspection (TBPSR_CSV_INSPECTION) - a
-- malware scanner is added when production hosting is set up (recorded as an open item). The first
-- slice imports customers (with one optional main address). Everything else in 000033 is unchanged:
-- the same states, approval rule (approver <> maker), immutable evidence and external identities.

ALTER TABLE migration_mappings DROP CONSTRAINT migration_mappings_source_system_check,
  DROP CONSTRAINT migration_mappings_entity_type_check;
ALTER TABLE migration_mappings
  ADD CONSTRAINT migration_mappings_source_system_check CHECK(source_system IN('DEMO','TEMPLATE')),
  ADD CONSTRAINT migration_mappings_entity_type_check CHECK(entity_type IN('product_sku','customer'));

ALTER TABLE migration_batches DROP CONSTRAINT migration_batches_source_system_check,
  DROP CONSTRAINT migration_batches_import_type_check;
ALTER TABLE migration_batches
  ADD CONSTRAINT migration_batches_source_system_check CHECK(source_system IN('DEMO','TEMPLATE')),
  ADD CONSTRAINT migration_batches_import_type_check CHECK(
    (source_system='DEMO' AND import_type='PRODUCT_SKU')
    OR (source_system='TEMPLATE' AND import_type IN('CUSTOMER')));

ALTER TABLE migration_files DROP CONSTRAINT migration_files_media_type_check,
  DROP CONSTRAINT migration_files_byte_size_check, DROP CONSTRAINT migration_files_row_count_check,
  DROP CONSTRAINT migration_files_check;
ALTER TABLE migration_files
  ADD CONSTRAINT migration_files_media_type_check CHECK(media_type IN('application/json','text/csv')),
  ADD CONSTRAINT migration_files_byte_size_check CHECK(
    (media_type='application/json' AND byte_size BETWEEN 1 AND 1048576)
    OR (media_type='text/csv' AND byte_size BETWEEN 1 AND 2097152)),
  ADD CONSTRAINT migration_files_row_count_check CHECK(
    (media_type='application/json' AND row_count BETWEEN 1 AND 100)
    OR (media_type='text/csv' AND row_count BETWEEN 1 AND 2000)),
  ADD CONSTRAINT migration_files_check CHECK(
    (scan_status='CLEAN')=(scan_evidence_json IS NOT NULL
      AND (attachment_id IS NOT NULL OR media_type='text/csv')));

-- The CSV bytes of a TEMPLATE file: private, written once, never changed or deleted.
CREATE TABLE migration_file_contents (
  file_id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  content bytea NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 2097152),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(company_id,file_id) REFERENCES migration_files(company_id,id)
);
CREATE FUNCTION guard_migration_file_content() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Migration file content is immutable' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM migration_files f WHERE f.company_id=NEW.company_id AND f.id=NEW.file_id
      AND f.media_type='text/csv' AND f.byte_size=octet_length(NEW.content)
      AND f.sha256=encode(sha256(NEW.content),'hex')) THEN
    RAISE EXCEPTION 'Migration file content does not match its file record' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER migration_file_contents_guard BEFORE INSERT OR UPDATE OR DELETE ON migration_file_contents
  FOR EACH ROW EXECUTE FUNCTION guard_migration_file_content();
CREATE TRIGGER migration_file_contents_no_truncate BEFORE TRUNCATE ON migration_file_contents
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

ALTER TABLE migration_rows DROP CONSTRAINT migration_rows_entity_type_check,
  DROP CONSTRAINT migration_rows_source_system_check, DROP CONSTRAINT migration_rows_target_table_check;
ALTER TABLE migration_rows
  ADD CONSTRAINT migration_rows_entity_type_check CHECK(entity_type IN('product','sku','customer')),
  ADD CONSTRAINT migration_rows_source_system_check CHECK(source_system IN('DEMO','TEMPLATE')),
  ADD CONSTRAINT migration_rows_target_table_check CHECK(target_table IN('products','product_skus','customers'));

ALTER TABLE external_identifiers DROP CONSTRAINT external_identifiers_entity_type_check,
  DROP CONSTRAINT external_identifiers_source_system_check, DROP CONSTRAINT external_identifiers_target_table_check;
ALTER TABLE external_identifiers
  ADD CONSTRAINT external_identifiers_entity_type_check CHECK(entity_type IN('product','sku','customer')),
  ADD CONSTRAINT external_identifiers_source_system_check CHECK(source_system IN('DEMO','TEMPLATE')),
  ADD CONSTRAINT external_identifiers_target_table_check CHECK(target_table IN('products','product_skus','customers'));

-- Entity/target pairing and same-company targets now include customers.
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
      OR (NEW.entity_type='customer' AND NEW.target_table='customers')) THEN RAISE EXCEPTION 'Target entity mismatch' USING ERRCODE='23514'; END IF;
  IF NEW.target_id IS NOT NULL AND ((NEW.target_table='products' AND NOT EXISTS(SELECT 1 FROM products WHERE company_id=NEW.company_id AND id=NEW.target_id))
      OR (NEW.target_table='product_skus' AND NOT EXISTS(SELECT 1 FROM product_skus WHERE company_id=NEW.company_id AND id=NEW.target_id))
      OR (NEW.target_table='customers' AND NOT EXISTS(SELECT 1 FROM customers WHERE company_id=NEW.company_id AND id=NEW.target_id))) THEN RAISE EXCEPTION 'Cross-company target' USING ERRCODE='23503'; END IF;
 END IF;
 IF TG_TABLE_NAME='migration_rows' THEN
  IF NOT EXISTS(SELECT 1 FROM migration_files WHERE id=NEW.file_id AND company_id=NEW.company_id AND migration_batch_id=NEW.batch_id AND scan_status='CLEAN') THEN RAISE EXCEPTION 'Staging requires scanned file of same batch' USING ERRCODE='23503'; END IF;
 END IF;
 RETURN NEW;
END; $$;
