-- ATT-SALES-DEMO-01. Tidak menambah akun/grant/config usaha.
CREATE TABLE sales_demo_file_intents (
 id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id), sales_order_id uuid NOT NULL,
 order_version integer NOT NULL CHECK(order_version>0), branch_id uuid NOT NULL, warehouse_id uuid NOT NULL, counter_id uuid NOT NULL,
 file_name varchar(255) NOT NULL, mime_type text NOT NULL CHECK(mime_type='image/png'), byte_size bigint NOT NULL CHECK(byte_size BETWEEN 1 AND 1048576),
 sha256 char(64) NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'), storage_key text NOT NULL,
 status text NOT NULL DEFAULT 'UPLOADING' CHECK(status IN ('UPLOADING','QUARANTINED','QUEUED','SCANNING','CLEAN','REJECTED','FAILED','CANCELLED')),
 attachment_id uuid, scan_evidence_json jsonb, failure_code text,
 maker_session_id uuid NOT NULL, maker_security_epoch integer NOT NULL CHECK(maker_security_epoch>0),
 version_no integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
 updated_at timestamptz, updated_by uuid, scan_started_at timestamptz,
 UNIQUE(company_id,id), UNIQUE(company_id,storage_key), UNIQUE(company_id,attachment_id),
 FOREIGN KEY(company_id,sales_order_id) REFERENCES sales_orders(company_id,id),
 FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id), FOREIGN KEY(company_id,warehouse_id) REFERENCES warehouses(company_id,id),
 FOREIGN KEY(company_id,counter_id) REFERENCES counters(company_id,id), FOREIGN KEY(company_id,maker_session_id) REFERENCES user_sessions(company_id,id),
 FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id), FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id),
 FOREIGN KEY(company_id,attachment_id) REFERENCES attachments(company_id,id),
 CHECK((status='CLEAN')=(attachment_id IS NOT NULL)), CHECK((status='CLEAN')=(scan_evidence_json IS NOT NULL))
);
CREATE UNIQUE INDEX sales_demo_one_pending_file ON sales_demo_file_intents(company_id,sales_order_id,order_version,created_by)
 WHERE status IN ('UPLOADING','QUARANTINED','QUEUED','SCANNING');
CREATE FUNCTION guard_sales_demo_file_intent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'File evidence cannot be deleted' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' AND (OLD.status='CLEAN' OR
   (to_jsonb(OLD)-ARRAY['status','attachment_id','scan_evidence_json','failure_code','version_no','updated_at','updated_by','scan_started_at']) IS DISTINCT FROM
   (to_jsonb(NEW)-ARRAY['status','attachment_id','scan_evidence_json','failure_code','version_no','updated_at','updated_by','scan_started_at']) OR NEW.version_no<>OLD.version_no+1 OR
   NOT ((OLD.status='UPLOADING' AND NEW.status='QUARANTINED') OR
        (OLD.status IN ('QUARANTINED','FAILED') AND NEW.status='QUEUED') OR
        (OLD.status='QUEUED' AND NEW.status='SCANNING') OR
        (OLD.status='SCANNING' AND NEW.status IN ('CLEAN','REJECTED','FAILED')) OR
        (OLD.status IN ('UPLOADING','QUARANTINED','QUEUED','REJECTED','FAILED') AND NEW.status='CANCELLED')))
 THEN RAISE EXCEPTION 'Invalid file lifecycle or immutable metadata' USING ERRCODE='23514'; END IF;
 IF NEW.status='CLEAN' AND NOT EXISTS(SELECT 1 FROM attachments a WHERE a.company_id=NEW.company_id AND a.id=NEW.attachment_id
   AND a.owning_type='sales_order' AND a.owning_id=NEW.sales_order_id AND a.storage_key=NEW.storage_key AND a.sha256=NEW.sha256
   AND a.byte_size=NEW.byte_size AND a.mime_type='image/png' AND a.classification='DEMO_INTERNAL' AND a.deleted_at IS NULL
   AND a.accepted_evidence_json=NEW.scan_evidence_json)
 THEN RAISE EXCEPTION 'Accepted attachment does not match intake' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER sales_demo_file_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_demo_file_intents FOR EACH ROW EXECUTE FUNCTION guard_sales_demo_file_intent();
CREATE FUNCTION guard_sales_demo_accepted_attachment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM sales_demo_file_intents f WHERE f.company_id=OLD.company_id AND f.attachment_id=OLD.id AND f.status='CLEAN')
 THEN RAISE EXCEPTION 'Accepted Sales file evidence is immutable' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END; $$;
CREATE TRIGGER sales_demo_attachment_immutable BEFORE UPDATE OR DELETE ON attachments FOR EACH ROW EXECUTE FUNCTION guard_sales_demo_accepted_attachment();

-- Semua cabang impor/stok existing dipertahankan; tambah parent Sales saja.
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
