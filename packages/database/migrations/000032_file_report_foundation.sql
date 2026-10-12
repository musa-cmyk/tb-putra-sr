-- Fondasi metadata sesuai Lock Database. Tidak menambah grant, storage atau scanner.
CREATE TABLE attachments (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  storage_key varchar(512) NOT NULL UNIQUE,
  file_name varchar(255) NOT NULL,
  mime_type varchar(128) NOT NULL,
  byte_size bigint NOT NULL CHECK (byte_size >= 0),
  sha256 char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  classification varchar(24) NOT NULL,
  uploaded_by uuid NOT NULL,
  uploaded_at timestamptz NOT NULL,
  deleted_at timestamptz,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  UNIQUE (company_id,id),
  FOREIGN KEY(company_id,uploaded_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX attachments_company_time_idx ON attachments(company_id,uploaded_at);
CREATE INDEX attachments_hash_idx ON attachments(sha256);
CREATE TABLE report_jobs (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  report_code varchar(64) NOT NULL,
  requested_by uuid NOT NULL,
  parameters_json jsonb NOT NULL CHECK (jsonb_typeof(parameters_json)='object'),
  as_of_at timestamptz NOT NULL,
  format varchar(12) NOT NULL CHECK (format IN ('PDF','XLSX','CSV')),
  status varchar(16) NOT NULL CHECK (status IN ('QUEUED','RUNNING','COMPLETED','FAILED')),
  output_attachment_id uuid,
  row_count bigint CHECK (row_count >= 0),
  completed_at timestamptz,
  error_message text,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  UNIQUE(company_id,id),
  FOREIGN KEY(company_id,requested_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,output_attachment_id) REFERENCES attachments(company_id,id) ON DELETE RESTRICT,
  -- Kontrak scanner/parent belum lengkap; fondasi tidak dapat mengaku menghasilkan file.
  CONSTRAINT report_jobs_output_closed CHECK (status <> 'COMPLETED' AND output_attachment_id IS NULL AND row_count IS NULL),
  CHECK ((status='FAILED')=(completed_at IS NOT NULL)),
  CHECK (error_message IS NULL OR status='FAILED')
);
CREATE INDEX report_jobs_requester_time_idx ON report_jobs(requested_by,created_at);
CREATE INDEX report_jobs_code_status_idx ON report_jobs(report_code,status);
CREATE FUNCTION guard_file_report_foundation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' OR TG_TABLE_NAME='attachments' THEN
    RAISE EXCEPTION 'File/report evidence cannot be deleted or rewritten in foundation' USING ERRCODE='23514';
  END IF;
  IF (NEW.id,NEW.company_id,NEW.report_code,NEW.requested_by,NEW.parameters_json,NEW.as_of_at,NEW.format,NEW.created_at,NEW.created_by)
    IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.report_code,OLD.requested_by,OLD.parameters_json,OLD.as_of_at,OLD.format,OLD.created_at,OLD.created_by) THEN
    RAISE EXCEPTION 'Report request snapshot is immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.status IN ('FAILED','COMPLETED') OR NOT ((OLD.status='QUEUED' AND NEW.status IN ('RUNNING','FAILED')) OR (OLD.status='RUNNING' AND NEW.status='FAILED')) OR NEW.version_no <> OLD.version_no+1 THEN
    RAISE EXCEPTION 'Report state transition is not enabled' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER attachments_foundation_immutable BEFORE UPDATE OR DELETE ON attachments FOR EACH ROW EXECUTE FUNCTION guard_file_report_foundation();
CREATE TRIGGER report_jobs_foundation_guard BEFORE UPDATE OR DELETE ON report_jobs FOR EACH ROW EXECUTE FUNCTION guard_file_report_foundation();
