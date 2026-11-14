-- CMD-13 tutup kas harian (CSH-CLOSE-01..04, keputusan Owner 2026-11-05) dan pembatalan draf
-- struk tunai (keputusan Owner 2026-11-14: draf yang belum diposting menahan penutupan kas).
-- Katalog izin tanpa grant. Tidak ada reopen/backdate (BR-11.12 masih PENDING).
INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000001001','cash.session.close','cash.session','close','Tutup sesi kas sendiri: hitung fisik, rekonsiliasi sumber, selisih',true),
('5a1e0000-0000-4000-8000-000000001002','payment.receipt.cancel','payment.receipt','cancel','Batalkan draf struk pembayaran yang belum diposting',true)
ON CONFLICT(code) DO NOTHING;

-- Bukti setiap percobaan penutupan. Immutable; percobaan berikutnya menambah baris baru.
CREATE TABLE cash_session_closings (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  cash_session_id uuid NOT NULL,
  attempt_no integer NOT NULL CHECK(attempt_no>0),
  cash_count_id uuid NOT NULL,
  session_version_before integer NOT NULL CHECK(session_version_before>0),
  session_version_after integer NOT NULL CHECK(session_version_after>session_version_before),
  expected_amount numeric(19,2) NOT NULL,
  actual_amount numeric(19,2) NOT NULL CHECK(actual_amount>=0),
  variance_amount numeric(19,2) NOT NULL CHECK(variance_amount=actual_amount-expected_amount),
  reason_code_id uuid,
  note text CHECK(note IS NULL OR length(btrim(note)) BETWEEN 1 AND 1000),
  outcome varchar(24) NOT NULL CHECK(outcome IN ('CLOSED','PENDING_APPROVAL')),
  approval_request_id uuid,
  source_json jsonb NOT NULL CHECK(jsonb_typeof(source_json)='object'),
  source_hash char(64) NOT NULL CHECK(source_hash ~ '^[a-f0-9]{64}$'),
  closed_by uuid NOT NULL,
  closing_txid bigint NOT NULL DEFAULT txid_current(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- CSH-CLOSE-02: toleransi otomatis Rp0. Selisih apa pun wajib alasan dan persetujuan.
  CHECK((variance_amount=0 AND outcome='CLOSED' AND approval_request_id IS NULL)
     OR (variance_amount<>0 AND outcome='PENDING_APPROVAL' AND approval_request_id IS NOT NULL AND reason_code_id IS NOT NULL)),
  UNIQUE(company_id,id), UNIQUE(company_id,cash_session_id,attempt_no), UNIQUE(company_id,cash_count_id),
  FOREIGN KEY(company_id,cash_session_id) REFERENCES cash_sessions(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(cash_count_id) REFERENCES cash_counts(id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,reason_code_id) REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,closed_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE TRIGGER cash_session_closings_immutable BEFORE UPDATE OR DELETE ON cash_session_closings
  FOR EACH ROW EXECUTE FUNCTION guard_cash_append_only();
CREATE TRIGGER cash_session_closings_no_truncate BEFORE TRUNCATE ON cash_session_closings
  FOR EACH STATEMENT EXECUTE FUNCTION guard_cash_append_only();

-- Request sudah diputus tidak-setuju (atau dikembalikan) sehingga kasir boleh menghitung ulang.
CREATE FUNCTION cash_closing_request_released(p_company uuid,p_request uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS(SELECT 1 FROM approval_requests r WHERE r.company_id=p_company AND r.id=p_request
    AND (r.status IN ('REJECTED','RETURNED','EXPIRED','CANCELLED')
      OR EXISTS(SELECT 1 FROM approval_actions a WHERE a.company_id=r.company_id
        AND a.approval_request_id=r.id AND a.action='RETURN')))
$$;

-- Hanya jalur status yang sah; sesi CLOSED tidak dapat diubah (tanpa reopen pada slice ini).
CREATE FUNCTION guard_cash_session_status() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE latest cash_session_closings%ROWTYPE;
BEGIN
  IF OLD.status='CLOSED' THEN
    RAISE EXCEPTION 'Closed cash session is immutable' USING ERRCODE='23514';
  END IF;
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    IF (NEW.actual_amount_cache,NEW.variance_amount_cache,NEW.closed_at,NEW.closed_by)
       IS DISTINCT FROM (OLD.actual_amount_cache,OLD.variance_amount_cache,OLD.closed_at,OLD.closed_by) THEN
      RAISE EXCEPTION 'Closing values change only with a closing transition' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT ((OLD.status='OPEN' AND NEW.status='CLOSING')
       OR (OLD.status='CLOSING' AND NEW.status IN ('CLOSED','PENDING_APPROVAL'))
       OR (OLD.status='PENDING_APPROVAL' AND NEW.status IN ('CLOSED','CLOSING'))) THEN
    RAISE EXCEPTION 'Cash session status transition is not allowed' USING ERRCODE='23514';
  END IF;
  IF OLD.status='OPEN' AND NEW.updated_by IS DISTINCT FROM OLD.cashier_id THEN
    RAISE EXCEPTION 'Only the session cashier starts closing' USING ERRCODE='23514';
  END IF;
  IF OLD.status='PENDING_APPROVAL' AND NEW.status='CLOSING' THEN
    SELECT * INTO latest FROM cash_session_closings WHERE company_id=OLD.company_id
      AND cash_session_id=OLD.id ORDER BY attempt_no DESC LIMIT 1;
    IF latest.id IS NULL OR latest.approval_request_id IS NULL
      OR NOT cash_closing_request_released(OLD.company_id,latest.approval_request_id) THEN
      RAISE EXCEPTION 'Pending closing returns to counting only after the checker releases it' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cash_sessions_status_guard BEFORE UPDATE ON cash_sessions
  FOR EACH ROW EXECUTE FUNCTION guard_cash_session_status();

-- Saat commit, status akhir harus cocok dengan bukti penutupan dan keputusan pemeriksa.
CREATE FUNCTION check_cash_session_closing() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s cash_sessions%ROWTYPE; w cash_session_closings%ROWTYPE; r approval_requests%ROWTYPE; sid uuid;
BEGIN
  IF TG_TABLE_NAME='cash_sessions' THEN sid:=NEW.id; ELSE sid:=NEW.cash_session_id; END IF;
  SELECT * INTO s FROM cash_sessions WHERE company_id=NEW.company_id AND id=sid;
  IF s.status NOT IN ('CLOSED','PENDING_APPROVAL') THEN
    IF TG_TABLE_NAME='cash_session_closings' THEN
      RAISE EXCEPTION 'Closing witness must commit with its session outcome' USING ERRCODE='23514';
    END IF;
    IF s.actual_amount_cache IS NOT NULL OR s.variance_amount_cache IS NOT NULL OR s.closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Unclosed session cannot keep closing values' USING ERRCODE='23514';
    END IF;
    RETURN NULL;
  END IF;
  SELECT * INTO w FROM cash_session_closings WHERE company_id=s.company_id AND cash_session_id=s.id
    ORDER BY attempt_no DESC LIMIT 1;
  IF w.id IS NULL OR s.actual_amount_cache IS DISTINCT FROM w.actual_amount
    OR s.variance_amount_cache IS DISTINCT FROM w.variance_amount THEN
    RAISE EXCEPTION 'Session closing values must match the latest closing witness' USING ERRCODE='23514';
  END IF;
  IF s.status='PENDING_APPROVAL' THEN
    SELECT * INTO r FROM approval_requests WHERE company_id=s.company_id AND id=w.approval_request_id;
    IF w.outcome<>'PENDING_APPROVAL' OR w.closing_txid<>txid_current() OR w.session_version_after<>s.version_no
      OR r.id IS NULL OR r.status NOT IN ('PENDING','IN_REVIEW') OR r.subject_type<>'cash.session_closing'
      OR r.subject_id<>s.id OR r.subject_version_no<>s.version_no OR r.action_code<>'cash.session.close_variance'
      OR s.closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Pending closing requires its open independent approval request' USING ERRCODE='23514';
    END IF;
  ELSE
    IF s.closed_at IS NULL OR s.closed_by IS NULL THEN
      RAISE EXCEPTION 'Closed session requires closing time and actor' USING ERRCODE='23514';
    END IF;
    IF w.outcome='CLOSED' THEN
      IF w.variance_amount<>0 OR w.session_version_after<>s.version_no THEN
        RAISE EXCEPTION 'Direct close requires a balanced count' USING ERRCODE='23514';
      END IF;
    ELSIF NOT EXISTS(SELECT 1 FROM approval_requests q JOIN approval_actions a
        ON a.company_id=q.company_id AND a.approval_request_id=q.id
      WHERE q.company_id=s.company_id AND q.id=w.approval_request_id AND q.status='APPROVED'
        AND q.subject_type='cash.session_closing' AND q.subject_id=s.id
        AND a.action='APPROVE' AND a.actor_id<>q.requested_by AND a.actor_id<>s.cashier_id) THEN
      RAISE EXCEPTION 'Variance close requires independent approval' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER cash_sessions_closing_check AFTER UPDATE ON cash_sessions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION check_cash_session_closing();
CREATE CONSTRAINT TRIGGER cash_session_closings_commit_check AFTER INSERT ON cash_session_closings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_cash_session_closing();

-- Pembatalan draf struk: DRAFT -> FAILED dengan alasan; nilai lain tidak berubah. Sesi kas
-- pemilik tetap harus OPEN (penjaga 000058).
CREATE FUNCTION guard_payment_receipt_cancel() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.cancelled_at,NEW.cancelled_by,NEW.cancel_reason_code_id)
     IS NOT DISTINCT FROM (OLD.cancelled_at,OLD.cancelled_by,OLD.cancel_reason_code_id)
     AND NOT (OLD.status='DRAFT' AND NEW.status='FAILED') THEN
    RETURN NEW;
  END IF;
  IF NOT (OLD.status='DRAFT' AND NEW.status='FAILED') OR OLD.cancelled_at IS NOT NULL
    OR NEW.cancelled_at IS NULL OR NEW.cancelled_by IS NULL OR NEW.cancel_reason_code_id IS NULL
    OR NEW.posted_at IS NOT NULL OR NEW.version_no<>OLD.version_no+1
    OR (NEW.customer_id,NEW.received_at,NEW.total_amount,NEW.unallocated_amount_cache,NEW.cash_session_id,
        NEW.verified_at,NEW.external_reference,NEW.idempotency_key)
       IS DISTINCT FROM
       (OLD.customer_id,OLD.received_at,OLD.total_amount,OLD.unallocated_amount_cache,OLD.cash_session_id,
        OLD.verified_at,OLD.external_reference,OLD.idempotency_key) THEN
    RAISE EXCEPTION 'Only an unposted draft receipt can be cancelled, with a reason' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_receipts_cancel_guard BEFORE UPDATE ON payment_receipts
  FOR EACH ROW EXECUTE FUNCTION guard_payment_receipt_cancel();
