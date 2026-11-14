-- DEC-RPT-STK-DEMO-001. Dua kode eksplisit; tidak menambah permission/grant/data.
ALTER TABLE report_jobs DROP CONSTRAINT report_jobs_output_closed;
ALTER TABLE report_jobs ADD CONSTRAINT report_jobs_output_closed CHECK (
 (report_code NOT IN ('MIGRATION_DEMO_PRODUCT_SKU_V1','INVENTORY_STOCK_QUANTITY_V1') AND status<>'COMPLETED' AND output_attachment_id IS NULL AND row_count IS NULL)
 OR (report_code IN ('MIGRATION_DEMO_PRODUCT_SKU_V1','INVENTORY_STOCK_QUANTITY_V1') AND ((status='COMPLETED' AND output_attachment_id IS NOT NULL AND row_count IS NOT NULL) OR (status<>'COMPLETED' AND output_attachment_id IS NULL AND row_count IS NULL)))
);
ALTER TABLE report_jobs ADD CONSTRAINT report_jobs_stock_snapshot CHECK (report_code<>'INVENTORY_STOCK_QUANTITY_V1' OR COALESCE(
 format='CSV' AND request_session_id IS NOT NULL AND request_security_epoch>0
 AND jsonb_typeof(source_snapshot_json)='object'
 AND source_snapshot_json->>'definition_version'='1' AND source_snapshot_json->>'metric_version'='1'
 AND source_snapshot_json->>'date_basis'='posting' AND source_snapshot_json->>'requested_by'=requested_by::text
 AND source_snapshot_json->'filters'=parameters_json
 AND (source_snapshot_json->>'data_as_of')::timestamptz=as_of_at
 AND (source_snapshot_json->>'generated_at')::timestamptz>=as_of_at
 AND jsonb_typeof(source_snapshot_json->'source_locations')='array'
 AND jsonb_typeof(source_snapshot_json->'rows')='array'
 AND (source_snapshot_json->>'row_count')::bigint BETWEEN 0 AND 100
 AND jsonb_array_length(source_snapshot_json->'rows')=(source_snapshot_json->>'row_count')::bigint
 AND (source_snapshot_json->>'byte_size')::bigint BETWEEN 1 AND 1048576
 AND source_snapshot_json->>'sha256' ~ '^[a-f0-9]{64}$'
 AND source_snapshot_json->>'source_hash' ~ '^[a-f0-9]{64}$'
 AND octet_length(decode(source_snapshot_json->>'csv_base64','base64'))=(source_snapshot_json->>'byte_size')::bigint
 ,false));
CREATE OR REPLACE FUNCTION guard_file_report_foundation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR TG_TABLE_NAME='attachments' THEN RAISE EXCEPTION 'File/report evidence immutable' USING ERRCODE='23514'; END IF;
 IF (NEW.id,NEW.company_id,NEW.report_code,NEW.requested_by,NEW.parameters_json,NEW.as_of_at,NEW.format,NEW.created_at,NEW.created_by,NEW.request_session_id,NEW.request_security_epoch,NEW.source_snapshot_json)
 IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.report_code,OLD.requested_by,OLD.parameters_json,OLD.as_of_at,OLD.format,OLD.created_at,OLD.created_by,OLD.request_session_id,OLD.request_security_epoch,OLD.source_snapshot_json) THEN RAISE EXCEPTION 'Report snapshot immutable' USING ERRCODE='23514'; END IF;
 IF OLD.status IN('FAILED','COMPLETED') OR NEW.version_no<>OLD.version_no+1 OR NOT ((OLD.status='QUEUED' AND NEW.status IN('RUNNING','FAILED')) OR (OLD.status='RUNNING' AND (NEW.status='FAILED' OR (NEW.status='COMPLETED' AND NEW.report_code IN ('MIGRATION_DEMO_PRODUCT_SKU_V1','INVENTORY_STOCK_QUANTITY_V1'))))) THEN RAISE EXCEPTION 'Invalid report state' USING ERRCODE='23514'; END IF;
 IF NEW.status='COMPLETED' AND NOT EXISTS(SELECT 1 FROM attachments WHERE company_id=NEW.company_id AND id=NEW.output_attachment_id AND classification='DEMO_INTERNAL' AND owning_type='report_job' AND owning_id=NEW.id AND accepted_evidence_json->>'result'='CLEAN') THEN RAISE EXCEPTION 'Report output evidence missing' USING ERRCODE='23514'; END IF;
 IF NEW.report_code='INVENTORY_STOCK_QUANTITY_V1' AND NEW.status='COMPLETED' THEN
  IF NOT EXISTS(SELECT 1 FROM attachments a WHERE a.company_id=NEW.company_id AND a.id=NEW.output_attachment_id AND a.owning_type='report_job' AND a.owning_id=NEW.id AND a.sha256=NEW.source_snapshot_json->>'sha256' AND a.byte_size=(NEW.source_snapshot_json->>'byte_size')::bigint AND a.mime_type='text/csv' AND NEW.row_count=(NEW.source_snapshot_json->>'row_count')::bigint) THEN RAISE EXCEPTION 'Stock output snapshot mismatch' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END; $$;
CREATE OR REPLACE FUNCTION guard_demo_attachment_insert() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF NOT EXISTS(SELECT 1 FROM report_jobs WHERE company_id=NEW.company_id AND id=NEW.owning_id AND report_code IN ('MIGRATION_DEMO_PRODUCT_SKU_V1','INVENTORY_STOCK_QUANTITY_V1') AND status='RUNNING') THEN RAISE EXCEPTION 'DEMO report parent mismatch' USING ERRCODE='23503'; END IF;
 ELSE RAISE EXCEPTION 'DEMO owning type unsupported' USING ERRCODE='23514'; END IF;
 IF NEW.owning_type='report_job' AND EXISTS(SELECT 1 FROM report_jobs WHERE id=NEW.owning_id AND company_id=NEW.company_id AND report_code='INVENTORY_STOCK_QUANTITY_V1') THEN
  IF NOT EXISTS(SELECT 1 FROM report_jobs j WHERE j.id=NEW.owning_id AND j.company_id=NEW.company_id AND j.status='RUNNING' AND NEW.mime_type='text/csv' AND NEW.sha256=j.source_snapshot_json->>'sha256' AND NEW.byte_size=(j.source_snapshot_json->>'byte_size')::bigint) THEN RAISE EXCEPTION 'Stock attachment snapshot mismatch' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END; $$;
