-- SIP-05 (keputusan Owner 2026-11-14): aktivasi penjualan usaha per perusahaan, hanya melalui
-- persetujuan F0-B dengan pemeriksa independen. Tahap 1: konfigurasi + persetujuan saja; penulis
-- Sales belum membacanya (tahap 2). Katalog izin tanpa grant.
INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000801','sales.runtime.configure','sales.runtime','configure','Ajukan aktivasi atau penonaktifan penjualan usaha (perlu pemeriksa independen)',true),
('5a1e0000-0000-4000-8000-000000000802','sales.order.read','sales.order','read','Baca pesanan penjualan dalam scope',false),
('5a1e0000-0000-4000-8000-000000000803','sales.order.create','sales.order','create','Buat draft pesanan penjualan',false),
('5a1e0000-0000-4000-8000-000000000804','sales.order.update','sales.order','update','Ubah draft pesanan penjualan',false)
ON CONFLICT(code) DO NOTHING;

CREATE TABLE sales_runtime_activations (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  mode varchar(16) NOT NULL CHECK(mode='LIVE'),
  -- SIP-01 tanpa pajak + SIP-02 pembulatan total ke Rp100 HALF_UP.
  calculation_profile varchar(32) NOT NULL CHECK(calculation_profile='NO_TAX_ROUND_100'),
  -- SIP-03: {PREFIX}/{KODE_CABANG}/{YYYYMM}/{0001}, urutan per cabang, reset bulanan.
  order_prefix varchar(8) NOT NULL CHECK(order_prefix ~ '^[A-Z]{2,6}$'),
  invoice_prefix varchar(8) NOT NULL CHECK(invoice_prefix ~ '^[A-Z]{2,6}$'),
  CHECK(order_prefix<>invoice_prefix),
  effective_from timestamptz NOT NULL,
  active boolean NOT NULL DEFAULT false,
  reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 1000),
  approval_request_id uuid, deactivation_request_id uuid,
  version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  UNIQUE(company_id,id),
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id),
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id),
  FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id),
  FOREIGN KEY(company_id,deactivation_request_id) REFERENCES approval_requests(company_id,id),
  CHECK((NOT active AND approval_request_id IS NULL AND deactivation_request_id IS NULL) OR
    (approval_request_id IS NOT NULL AND ((active AND deactivation_request_id IS NULL) OR (NOT active AND deactivation_request_id IS NOT NULL))))
);
-- Paling banyak satu aktivasi aktif per perusahaan.
CREATE UNIQUE INDEX sales_runtime_activations_one_active ON sales_runtime_activations(company_id) WHERE active;

CREATE FUNCTION guard_sales_runtime_activation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE request_id uuid; expected_action_code text;
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'Sales activation history is immutable' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.active OR NEW.approval_request_id IS NOT NULL OR NEW.deactivation_request_id IS NOT NULL OR NEW.version_no<>1 THEN
      RAISE EXCEPTION 'Sales activation starts as an unapproved draft' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.deactivation_request_id IS NOT NULL OR NEW.active=OLD.active OR NEW.version_no<>OLD.version_no+1 OR
    (NEW.id,NEW.company_id,NEW.mode,NEW.calculation_profile,NEW.order_prefix,NEW.invoice_prefix,NEW.effective_from,NEW.reason,NEW.created_at,NEW.created_by)
    IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.mode,OLD.calculation_profile,OLD.order_prefix,OLD.invoice_prefix,OLD.effective_from,OLD.reason,OLD.created_at,OLD.created_by)
  THEN RAISE EXCEPTION 'Sales activation values are immutable; create a new draft' USING ERRCODE='23514'; END IF;
  IF NEW.active THEN
    request_id:=NEW.approval_request_id; expected_action_code:='sales.runtime.activate';
    IF OLD.approval_request_id IS NOT NULL OR NEW.deactivation_request_id IS NOT NULL THEN
      RAISE EXCEPTION 'Invalid sales activation lineage' USING ERRCODE='23514';
    END IF;
  ELSE
    request_id:=NEW.deactivation_request_id; expected_action_code:='sales.runtime.deactivate';
    IF NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id THEN
      RAISE EXCEPTION 'Sales activation history is immutable' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM approval_requests r JOIN approval_actions a ON a.company_id=r.company_id AND a.approval_request_id=r.id
     WHERE r.company_id=NEW.company_id AND r.id=request_id AND r.subject_type='sales.runtime_activation'
     AND r.subject_id=NEW.id AND r.action_code=expected_action_code AND r.subject_version_no=OLD.version_no
     AND r.status='PENDING' AND a.action='APPROVE' AND a.actor_id<>r.requested_by)
  THEN RAISE EXCEPTION 'Independent canonical approval is required' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_runtime_activation_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_runtime_activations
FOR EACH ROW EXECUTE FUNCTION guard_sales_runtime_activation();
CREATE TRIGGER sales_runtime_activation_no_truncate BEFORE TRUNCATE ON sales_runtime_activations
FOR EACH STATEMENT EXECUTE FUNCTION guard_sales_runtime_activation();
