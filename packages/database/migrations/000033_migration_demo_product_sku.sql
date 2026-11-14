-- Addendum DEMO Product/SKU: hanya DDL/catalog, tanpa grant/config/data usaha.
CREATE TABLE migration_mappings (
 id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id),
 source_system varchar(32) NOT NULL CHECK(source_system='DEMO'), source_version varchar(24) NOT NULL CHECK(source_version='1'),
 entity_type varchar(24) NOT NULL CHECK(entity_type='product_sku'), mapping_version integer NOT NULL CHECK(mapping_version=1),
 mapping_json jsonb NOT NULL, transform_version integer NOT NULL CHECK(transform_version=1), effective_from timestamptz NOT NULL DEFAULT now(), effective_to timestamptz,
 active boolean NOT NULL DEFAULT true, version_no integer NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
 UNIQUE(company_id,id), UNIQUE(company_id,source_system,source_version,entity_type,mapping_version),
 FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id), FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id)
);
CREATE TABLE migration_batches (
 id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id), source_system varchar(32) NOT NULL CHECK(source_system='DEMO'),
 source_version varchar(24) NOT NULL CHECK(source_version='1'), import_type varchar(32) NOT NULL CHECK(import_type='PRODUCT_SKU'), branch_id uuid,
 status varchar(24) NOT NULL CHECK(status IN('DRAFT','FILE_UPLOADED','MAPPED','VALIDATING','VALIDATED','NEEDS_REVIEW','APPROVED','COMMITTING','COMMITTED','RECONCILING','RECONCILED','FAILED','CANCELLED','SUPERSEDED')),
 cutoff_at timestamptz, mapping_version integer, mapping_id uuid, file_id uuid, approval_request_id uuid,
 summary_json jsonb NOT NULL DEFAULT '{}', worker_context_json jsonb, approved_snapshot_json jsonb,
 approved_by uuid, approved_at timestamptz, committed_at timestamptz, reconciliation_json jsonb,
 version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0), created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
 UNIQUE(company_id,id), CHECK(branch_id IS NULL),
 FOREIGN KEY(company_id,mapping_id) REFERENCES migration_mappings(company_id,id),
 FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id),
 FOREIGN KEY(company_id,approved_by) REFERENCES users(company_id,id), FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id),
 FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id),
 CHECK((approved_by IS NULL)=(approved_at IS NULL)),
 CHECK(status NOT IN('APPROVED','COMMITTING','COMMITTED','RECONCILING','RECONCILED') OR (approved_by IS NOT NULL AND approved_by<>created_by AND approved_snapshot_json IS NOT NULL AND approval_request_id IS NOT NULL))
);
CREATE TABLE migration_files (
 id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id), migration_batch_id uuid NOT NULL,
 attachment_id uuid, original_name varchar(255) NOT NULL, media_type varchar(128) NOT NULL CHECK(media_type='application/json'),
 sha256 char(64) NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'), byte_size bigint NOT NULL CHECK(byte_size BETWEEN 1 AND 1048576), storage_key varchar(512) NOT NULL UNIQUE,
 schema_version integer NOT NULL CHECK(schema_version=1), sheet_name varchar(128), row_count integer CHECK(row_count BETWEEN 1 AND 100),
 scan_status varchar(24) NOT NULL CHECK(scan_status IN('UPLOADING','QUARANTINED','CLEAN','REJECTED','UNAVAILABLE')),
 scan_evidence_json jsonb, version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0), created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
 UNIQUE(company_id,id), UNIQUE(migration_batch_id,sha256),
 FOREIGN KEY(company_id,migration_batch_id) REFERENCES migration_batches(company_id,id),
 FOREIGN KEY(company_id,attachment_id) REFERENCES attachments(company_id,id), FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id),
 FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id),
 CHECK((scan_status='CLEAN')=(scan_evidence_json IS NOT NULL AND attachment_id IS NOT NULL))
);
ALTER TABLE migration_batches ADD FOREIGN KEY(company_id,file_id) REFERENCES migration_files(company_id,id);
CREATE TABLE migration_rows (
 id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id), batch_id uuid NOT NULL, file_id uuid NOT NULL,
 row_ref varchar(64) NOT NULL, entity_type varchar(24) NOT NULL CHECK(entity_type IN('product','sku')),
 source_system varchar(32) NOT NULL CHECK(source_system='DEMO'), source_version varchar(24) NOT NULL CHECK(source_version='1'), source_record_id varchar(72) NOT NULL,
 source_hash char(64) NOT NULL CHECK(source_hash ~ '^[a-f0-9]{64}$'), mapping_version integer NOT NULL CHECK(mapping_version=1), transform_version integer NOT NULL CHECK(transform_version=1),
 raw_json jsonb NOT NULL, normalized_json jsonb NOT NULL, validation_status varchar(24) NOT NULL CHECK(validation_status IN('VALID','ERROR','COMMITTED','REPLAYED')),
 issues_json jsonb NOT NULL DEFAULT '[]', target_table varchar(32) CHECK(target_table IN('products','product_skus')), target_id uuid,
 version_no integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
 UNIQUE(company_id,id), UNIQUE(file_id,row_ref), UNIQUE(file_id,entity_type,source_record_id),
 FOREIGN KEY(company_id,batch_id) REFERENCES migration_batches(company_id,id), FOREIGN KEY(company_id,file_id) REFERENCES migration_files(company_id,id),
 FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id), FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id),
 CHECK((target_id IS NULL)=(target_table IS NULL))
);
CREATE TABLE external_identifiers (
 id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id), source_system varchar(32) NOT NULL CHECK(source_system='DEMO'),
 source_version varchar(24) NOT NULL CHECK(source_version='1'), entity_type varchar(24) NOT NULL CHECK(entity_type IN('product','sku')), source_record_id varchar(72) NOT NULL,
 source_hash char(64) NOT NULL, target_table varchar(32) NOT NULL CHECK(target_table IN('products','product_skus')), target_id uuid NOT NULL, migration_batch_id uuid NOT NULL,
 active boolean NOT NULL DEFAULT true, version_no integer NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
 UNIQUE(company_id,id), FOREIGN KEY(company_id,migration_batch_id) REFERENCES migration_batches(company_id,id), FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id),
 FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id)
);
CREATE UNIQUE INDEX migration_external_identity_unique ON external_identifiers(company_id,source_system,entity_type,source_record_id) WHERE active;
CREATE INDEX migration_batches_company_time ON migration_batches(company_id,created_at,id);
CREATE INDEX migration_rows_batch_file ON migration_rows(company_id,batch_id,file_id);
ALTER TABLE attachments ADD COLUMN owning_type varchar(32), ADD COLUMN owning_id uuid, ADD COLUMN accepted_evidence_json jsonb;
ALTER TABLE report_jobs ADD COLUMN request_session_id uuid, ADD COLUMN request_security_epoch integer, ADD COLUMN source_snapshot_json jsonb,
 ADD FOREIGN KEY(company_id,request_session_id) REFERENCES user_sessions(company_id,id);
ALTER TABLE report_jobs DROP CONSTRAINT report_jobs_output_closed;
ALTER TABLE report_jobs ADD CONSTRAINT report_jobs_output_closed CHECK (
 (report_code<>'MIGRATION_DEMO_PRODUCT_SKU_V1' AND status<>'COMPLETED' AND output_attachment_id IS NULL AND row_count IS NULL)
 OR (report_code='MIGRATION_DEMO_PRODUCT_SKU_V1' AND ((status='COMPLETED' AND output_attachment_id IS NOT NULL AND row_count IS NOT NULL) OR (status<>'COMPLETED' AND output_attachment_id IS NULL AND row_count IS NULL)))
);
ALTER TABLE report_jobs DROP CONSTRAINT report_jobs_check;
ALTER TABLE report_jobs ADD CONSTRAINT report_jobs_completion_timestamp CHECK((status IN('FAILED','COMPLETED'))=(completed_at IS NOT NULL));
CREATE OR REPLACE FUNCTION guard_file_report_foundation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR TG_TABLE_NAME='attachments' THEN RAISE EXCEPTION 'File/report evidence immutable' USING ERRCODE='23514'; END IF;
 IF (NEW.id,NEW.company_id,NEW.report_code,NEW.requested_by,NEW.parameters_json,NEW.as_of_at,NEW.format,NEW.created_at,NEW.created_by,NEW.request_session_id,NEW.request_security_epoch,NEW.source_snapshot_json)
 IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.report_code,OLD.requested_by,OLD.parameters_json,OLD.as_of_at,OLD.format,OLD.created_at,OLD.created_by,OLD.request_session_id,OLD.request_security_epoch,OLD.source_snapshot_json) THEN RAISE EXCEPTION 'Report snapshot immutable' USING ERRCODE='23514'; END IF;
 IF OLD.status IN('FAILED','COMPLETED') OR NEW.version_no<>OLD.version_no+1 OR NOT ((OLD.status='QUEUED' AND NEW.status IN('RUNNING','FAILED')) OR (OLD.status='RUNNING' AND (NEW.status='FAILED' OR (NEW.status='COMPLETED' AND NEW.report_code='MIGRATION_DEMO_PRODUCT_SKU_V1')))) THEN RAISE EXCEPTION 'Invalid report state' USING ERRCODE='23514'; END IF;
 IF NEW.status='COMPLETED' AND NOT EXISTS(SELECT 1 FROM attachments WHERE company_id=NEW.company_id AND id=NEW.output_attachment_id AND classification='DEMO_INTERNAL' AND owning_type='report_job' AND owning_id=NEW.id AND accepted_evidence_json->>'result'='CLEAN') THEN RAISE EXCEPTION 'Report output evidence missing' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END; $$;
CREATE FUNCTION guard_migration_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF NOT ((OLD.scan_status='UPLOADING' AND NEW.scan_status='QUARANTINED') OR (OLD.scan_status IN('QUARANTINED','UNAVAILABLE') AND NEW.scan_status IN('CLEAN','REJECTED','UNAVAILABLE')) OR (OLD.scan_status='CLEAN' AND NEW.scan_status='CLEAN' AND NEW.attachment_id=OLD.attachment_id)) THEN RAISE EXCEPTION 'Invalid scan state transition' USING ERRCODE='23514'; END IF;
  IF (NEW.id,NEW.company_id,NEW.migration_batch_id,NEW.original_name,NEW.media_type,NEW.sha256,NEW.byte_size,NEW.storage_key,NEW.schema_version,NEW.created_at,NEW.created_by) IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.migration_batch_id,OLD.original_name,OLD.media_type,OLD.sha256,OLD.byte_size,OLD.storage_key,OLD.schema_version,OLD.created_at,OLD.created_by) OR NEW.version_no<>OLD.version_no+1 OR (OLD.scan_evidence_json IS NOT NULL AND NEW.scan_evidence_json IS DISTINCT FROM OLD.scan_evidence_json) THEN RAISE EXCEPTION 'File evidence immutable' USING ERRCODE='23514'; END IF;
 END IF;
 IF TG_TABLE_NAME='migration_rows' AND TG_OP='UPDATE' THEN
  IF NEW.version_no<>OLD.version_no+1 OR (NEW.created_at,NEW.created_by,NEW.source_system,NEW.source_version) IS DISTINCT FROM (OLD.created_at,OLD.created_by,OLD.source_system,OLD.source_version) THEN RAISE EXCEPTION 'Row version/provenance immutable' USING ERRCODE='23514'; END IF;
  IF (NEW.id,NEW.company_id,NEW.batch_id,NEW.file_id,NEW.row_ref,NEW.entity_type,NEW.source_record_id,NEW.source_hash,NEW.raw_json,NEW.normalized_json,NEW.mapping_version,NEW.transform_version) IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.batch_id,OLD.file_id,OLD.row_ref,OLD.entity_type,OLD.source_record_id,OLD.source_hash,OLD.raw_json,OLD.normalized_json,OLD.mapping_version,OLD.transform_version) OR OLD.validation_status IN('COMMITTED','REPLAYED') THEN RAISE EXCEPTION 'Raw/committed row immutable' USING ERRCODE='23514'; END IF;
 END IF;
 IF TG_TABLE_NAME IN('migration_rows','external_identifiers') THEN
  IF (NEW.entity_type='product' AND NEW.target_table='product_skus') OR (NEW.entity_type='sku' AND NEW.target_table='products') THEN RAISE EXCEPTION 'Target entity mismatch' USING ERRCODE='23514'; END IF;
  IF NEW.target_id IS NOT NULL AND ((NEW.target_table='products' AND NOT EXISTS(SELECT 1 FROM products WHERE company_id=NEW.company_id AND id=NEW.target_id)) OR (NEW.target_table='product_skus' AND NOT EXISTS(SELECT 1 FROM product_skus WHERE company_id=NEW.company_id AND id=NEW.target_id))) THEN RAISE EXCEPTION 'Cross-company target' USING ERRCODE='23503'; END IF;
 END IF;
 IF TG_TABLE_NAME='migration_rows' THEN
  IF NOT EXISTS(SELECT 1 FROM migration_files WHERE id=NEW.file_id AND company_id=NEW.company_id AND migration_batch_id=NEW.batch_id AND scan_status='CLEAN') THEN RAISE EXCEPTION 'Staging requires scanned file of same batch' USING ERRCODE='23503'; END IF;
 END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER migration_batches_guard BEFORE UPDATE OR DELETE ON migration_batches FOR EACH ROW EXECUTE FUNCTION guard_migration_evidence();
CREATE TRIGGER migration_files_guard BEFORE UPDATE OR DELETE ON migration_files FOR EACH ROW EXECUTE FUNCTION guard_migration_evidence();
CREATE TRIGGER migration_rows_guard BEFORE INSERT OR UPDATE OR DELETE ON migration_rows FOR EACH ROW EXECUTE FUNCTION guard_migration_evidence();
CREATE TRIGGER migration_mappings_guard BEFORE UPDATE OR DELETE ON migration_mappings FOR EACH ROW EXECUTE FUNCTION guard_migration_evidence();
CREATE TRIGGER external_identifiers_guard BEFORE INSERT OR UPDATE OR DELETE ON external_identifiers FOR EACH ROW EXECUTE FUNCTION guard_migration_evidence();
CREATE FUNCTION guard_demo_attachment_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.classification<>'DEMO_INTERNAL' THEN
  IF NEW.owning_type IS NOT NULL OR NEW.owning_id IS NOT NULL OR NEW.accepted_evidence_json IS NOT NULL THEN RAISE EXCEPTION 'DEMO evidence requires DEMO classification' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.accepted_evidence_json->>'result' IS DISTINCT FROM 'CLEAN'
  OR NEW.accepted_evidence_json->>'provider' IS DISTINCT FROM 'ClamAV'
  OR NEW.accepted_evidence_json->>'engine_version' IS DISTINCT FROM '1.5.4'
  OR NEW.accepted_evidence_json->>'sha256' IS DISTINCT FROM trim(NEW.sha256)
  OR NEW.accepted_evidence_json->>'mime_type' IS DISTINCT FROM NEW.mime_type
  OR (NEW.accepted_evidence_json->>'byte_size')::bigint IS DISTINCT FROM NEW.byte_size
  OR NEW.byte_size NOT BETWEEN 1 AND 1048576
  OR NEW.owning_type IS NULL OR NEW.owning_id IS NULL
 THEN RAISE EXCEPTION 'DEMO scan receipt does not match object' USING ERRCODE='23514'; END IF;
 IF NEW.owning_type='migration_batch' THEN
  IF NOT EXISTS(SELECT 1 FROM migration_files WHERE company_id=NEW.company_id AND migration_batch_id=NEW.owning_id AND storage_key=NEW.storage_key AND sha256=NEW.sha256 AND byte_size=NEW.byte_size AND scan_status IN('QUARANTINED','UNAVAILABLE')) THEN RAISE EXCEPTION 'DEMO intake parent mismatch' USING ERRCODE='23503'; END IF;
 ELSIF NEW.owning_type='report_job' THEN
  IF NOT EXISTS(SELECT 1 FROM report_jobs WHERE company_id=NEW.company_id AND id=NEW.owning_id AND report_code='MIGRATION_DEMO_PRODUCT_SKU_V1' AND status='RUNNING') THEN RAISE EXCEPTION 'DEMO report parent mismatch' USING ERRCODE='23503'; END IF;
 ELSE RAISE EXCEPTION 'DEMO owning type unsupported' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER attachments_demo_insert BEFORE INSERT ON attachments FOR EACH ROW EXECUTE FUNCTION guard_demo_attachment_insert();
INSERT INTO permissions(id,code,module,action,description,sensitive)
SELECT ('93300000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,code,split_part(code,'.',1),split_part(code,'.',2),'MCA DEMO capability (no grants)',true
FROM (VALUES(1,'migration.manage'),(2,'migration.read'),(3,'migration.validate'),(4,'migration.approve'),(5,'migration.commit'),(6,'reconciliation.run')) v(n,code)
ON CONFLICT(code) DO NOTHING;
