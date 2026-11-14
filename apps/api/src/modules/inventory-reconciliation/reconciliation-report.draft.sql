-- DRAFT ONLY, outside migrations; NEVER applied by this source batch.
-- Requires reconciliation.draft.sql and schema through 000039. No grants/data,
-- no scanner/storage activation; SQL metadata checks are not scanner proof.
-- Original demo/stock/Sales branches retained verbatim below, not broadened.
ALTER TABLE report_jobs DROP CONSTRAINT report_jobs_output_closed;
ALTER TABLE report_jobs ADD CONSTRAINT report_jobs_output_closed CHECK (
 ((

 (report_code NOT IN ('MIGRATION_DEMO_PRODUCT_SKU_V1','INVENTORY_STOCK_QUANTITY_V1') AND status<>'COMPLETED' AND output_attachment_id IS NULL AND row_count IS NULL)
 OR (report_code IN ('MIGRATION_DEMO_PRODUCT_SKU_V1','INVENTORY_STOCK_QUANTITY_V1') AND ((status='COMPLETED' AND output_attachment_id IS NOT NULL AND row_count IS NOT NULL) OR (status<>'COMPLETED' AND output_attachment_id IS NULL AND row_count IS NULL)))
 ) AND report_code<>'INVENTORY_RECONCILIATION_V1')
 OR (report_code='INVENTORY_RECONCILIATION_V1' AND (
  (status='COMPLETED' AND output_attachment_id IS NOT NULL AND row_count IS NOT NULL)
  OR (status<>'COMPLETED' AND output_attachment_id IS NULL AND row_count IS NULL)))
);
ALTER TABLE report_jobs ADD CONSTRAINT aud01_report_snapshot CHECK (
 report_code<>'INVENTORY_RECONCILIATION_V1' OR COALESCE(
  format='CSV' AND request_session_id IS NOT NULL AND request_security_epoch>=0
  AND parameters_json->>'definition_version'='1' AND parameters_json->>'run_id' IS NOT NULL
  AND source_snapshot_json->>'definition_version'='1'
  AND source_snapshot_json->>'context_hash' ~ '^[a-f0-9]{64}$'
  AND source_snapshot_json->'snapshot'->>'definition_version'='1'
  AND source_snapshot_json->'snapshot'->>'company_id'=company_id::text
  AND source_snapshot_json->'snapshot'->>'run_id'=parameters_json->>'run_id'
  AND (source_snapshot_json->'snapshot'->>'captured_at')::timestamptz=as_of_at
  AND source_snapshot_json->'snapshot'->>'source_hash' ~ '^[a-f0-9]{64}$'
  AND jsonb_typeof(source_snapshot_json->'snapshot'->'rows')='array'
  AND (source_snapshot_json->'snapshot'->>'row_count')::integer BETWEEN 0 AND 100
  AND jsonb_array_length(source_snapshot_json->'snapshot'->'rows')=(source_snapshot_json->'snapshot'->>'row_count')::integer,false)
);
CREATE UNIQUE INDEX aud01_one_output_per_job ON attachments(company_id,owning_id)
 WHERE classification='RECONCILIATION_PRIVATE';
CREATE FUNCTION guard_aud01_report_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.report_code<>'INVENTORY_RECONCILIATION_V1' THEN RETURN NEW; END IF;
 IF NEW.status<>'QUEUED' OR NEW.version_no<>1 OR NEW.completed_at IS NOT NULL OR NEW.error_message IS NOT NULL
  OR NEW.output_attachment_id IS NOT NULL OR NEW.row_count IS NOT NULL
  OR NEW.created_by IS DISTINCT FROM NEW.requested_by
  OR NOT EXISTS(SELECT 1 FROM reconciliation_runs r WHERE r.company_id=NEW.company_id
   AND r.id=(NEW.parameters_json->>'run_id')::uuid AND r.run_type='INVENTORY_ON_HAND_V1' AND r.status='COMPLETED'
   AND r.result_json->'snapshot'=NEW.source_snapshot_json->'snapshot')
 THEN RAISE EXCEPTION 'AUD01 request parent/state mismatch' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER aud01_report_insert BEFORE INSERT ON report_jobs FOR EACH ROW EXECUTE FUNCTION guard_aud01_report_insert();
CREATE OR REPLACE FUNCTION guard_file_report_foundation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN

 -- Narrow AUD01 branch. All legacy branches below remain verbatim.
 -- Branch on table shape before preparing any report-only RECORD fields.
 IF TG_TABLE_NAME='report_jobs' THEN
 IF (CASE WHEN TG_OP='DELETE' THEN OLD.report_code ELSE NEW.report_code END)='INVENTORY_RECONCILIATION_V1' THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'AUD01 evidence immutable' USING ERRCODE='23514'; END IF;
  IF (to_jsonb(NEW)-ARRAY['status','output_attachment_id','row_count','completed_at','error_message','version_no','updated_at','updated_by'])
   IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','output_attachment_id','row_count','completed_at','error_message','version_no','updated_at','updated_by'])
   OR OLD.status IN ('COMPLETED','FAILED') OR NEW.version_no<>OLD.version_no+1
   OR NOT ((OLD.status='QUEUED' AND NEW.status IN ('RUNNING','FAILED')) OR (OLD.status='RUNNING' AND NEW.status IN ('COMPLETED','FAILED')))
  THEN RAISE EXCEPTION 'AUD01 immutable snapshot/state' USING ERRCODE='23514'; END IF;
  IF NEW.status='COMPLETED' AND NOT EXISTS(
   SELECT 1 FROM attachments a WHERE a.company_id=NEW.company_id AND a.id=NEW.output_attachment_id
    AND a.owning_type='report_job' AND a.owning_id=NEW.id AND a.classification='RECONCILIATION_PRIVATE' AND a.deleted_at IS NULL
    AND a.accepted_evidence_json->>'job_id'=NEW.id::text AND a.accepted_evidence_json->>'attachment_id'=a.id::text
    AND NEW.row_count=(NEW.source_snapshot_json->'snapshot'->>'row_count')::bigint)
  THEN RAISE EXCEPTION 'AUD01 attachment parent missing' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 END IF;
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

 -- Stored identity metadata cannot prove a scanner verdict. The trusted adapter
 -- must freshly verify bytes + signed receipt in service before commit/delivery.
 IF NEW.classification='RECONCILIATION_PRIVATE' THEN
  IF NOT COALESCE(NEW.owning_type='report_job' AND NEW.deleted_at IS NULL AND NEW.mime_type='text/csv'
   AND NEW.byte_size BETWEEN 1 AND 1048576
   AND NEW.accepted_evidence_json->>'definition_version'='1'
   AND NEW.accepted_evidence_json->>'report_code'='INVENTORY_RECONCILIATION_V1'
   AND NEW.accepted_evidence_json->>'company_id'=NEW.company_id::text
   AND NEW.accepted_evidence_json->>'job_id'=NEW.owning_id::text
   AND NEW.accepted_evidence_json->>'attachment_id'=NEW.id::text
   AND NEW.accepted_evidence_json->>'requested_by'=NEW.uploaded_by::text AND NEW.created_by=NEW.uploaded_by
   AND NEW.accepted_evidence_json->>'sha256'=trim(NEW.sha256)
   AND (NEW.accepted_evidence_json->>'byte_size')::bigint=NEW.byte_size
   AND NEW.accepted_evidence_json->>'media_type'=NEW.mime_type
   AND NEW.file_name='inventory-reconciliation-'||NEW.owning_id::text||'.csv'
   AND NEW.storage_key=NEW.company_id::text||'/inventory-reconciliation/'||NEW.owning_id::text||'/'||NEW.id::text||'.csv'
   AND EXISTS(SELECT 1 FROM report_jobs j WHERE j.company_id=NEW.company_id AND j.id=NEW.owning_id
    AND j.report_code='INVENTORY_RECONCILIATION_V1' AND j.status='RUNNING'
    AND j.requested_by=NEW.uploaded_by
    AND NEW.accepted_evidence_json->>'request_session_id'=j.request_session_id::text
    AND (NEW.accepted_evidence_json->>'request_security_epoch')::integer=j.request_security_epoch
    AND NEW.accepted_evidence_json->>'run_id'=j.parameters_json->>'run_id'
    AND NEW.accepted_evidence_json->>'source_hash'=j.source_snapshot_json->'snapshot'->>'source_hash'
    AND NEW.accepted_evidence_json->>'branch_id'=j.source_snapshot_json->'snapshot'->>'branch_id'
    AND NEW.accepted_evidence_json->>'warehouse_id'=j.source_snapshot_json->'snapshot'->>'warehouse_id'
    AND (NEW.accepted_evidence_json->>'generated_at')::timestamptz>=j.as_of_at
    AND (NEW.accepted_evidence_json->>'generated_at')::timestamptz<=clock_timestamp()),false)
  THEN RAISE EXCEPTION 'AUD01 output identity mismatch' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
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
 ELSIF NEW.owning_type='sales_order' THEN
  IF NEW.mime_type<>'image/png' OR NOT EXISTS(
    SELECT 1 FROM sales_demo_file_intents f JOIN sales_orders o ON o.company_id=f.company_id AND o.id=f.sales_order_id
      JOIN user_sessions s ON s.company_id=f.company_id AND s.id=f.maker_session_id
      JOIN users u ON u.company_id=s.company_id AND u.id=s.user_id
    WHERE f.company_id=NEW.company_id AND f.sales_order_id=NEW.owning_id AND f.storage_key=NEW.storage_key
      AND f.sha256=NEW.sha256 AND f.byte_size=NEW.byte_size AND f.file_name=NEW.file_name AND f.mime_type=NEW.mime_type
      AND f.status='SCANNING' AND o.status='DRAFT' AND o.version_no=f.order_version
      AND f.created_by=NEW.uploaded_by AND f.created_by=NEW.created_by AND s.user_id=f.created_by
      AND s.security_epoch=f.maker_security_epoch AND s.status='ACTIVE' AND s.revoked_at IS NULL
      AND s.idle_expires_at>clock_timestamp() AND s.absolute_expires_at>clock_timestamp()
      AND s.selected_branch_id=f.branch_id AND s.selected_warehouse_id=f.warehouse_id AND s.selected_counter_id=f.counter_id
      AND u.active AND u.deleted_at IS NULL AND u.account_status='ACTIVE')
    OR NEW.accepted_evidence_json->>'definition_version' IS NULL
    OR NOT (NEW.accepted_evidence_json->>'definition_version' ~ '^[0-9]+$')
    OR (NEW.accepted_evidence_json->>'scanned_at')::timestamptz IS NULL
    OR (NEW.accepted_evidence_json->>'definition_built_at')::timestamptz IS NULL
    OR (NEW.accepted_evidence_json->>'scanned_at')::timestamptz < (NEW.accepted_evidence_json->>'definition_built_at')::timestamptz
    OR (NEW.accepted_evidence_json->>'scanned_at')::timestamptz - (NEW.accepted_evidence_json->>'definition_built_at')::timestamptz > interval '24 hours'
    OR (NEW.accepted_evidence_json->>'scanned_at')::timestamptz > clock_timestamp()+interval '30 seconds'
  THEN RAISE EXCEPTION 'Sales intake/scan parent mismatch' USING ERRCODE='23514'; END IF;
 ELSE RAISE EXCEPTION 'DEMO owning type unsupported' USING ERRCODE='23514'; END IF;
 IF NEW.owning_type='report_job' AND EXISTS(SELECT 1 FROM report_jobs WHERE id=NEW.owning_id AND company_id=NEW.company_id AND report_code='INVENTORY_STOCK_QUANTITY_V1') THEN
  IF NOT EXISTS(SELECT 1 FROM report_jobs j WHERE j.id=NEW.owning_id AND j.company_id=NEW.company_id AND j.status='RUNNING' AND NEW.mime_type='text/csv' AND NEW.sha256=j.source_snapshot_json->>'sha256' AND NEW.byte_size=(j.source_snapshot_json->>'byte_size')::bigint) THEN RAISE EXCEPTION 'Stock attachment snapshot mismatch' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END; $$;
