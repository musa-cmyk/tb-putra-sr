-- L025-RSV-01: konfigurasi tanpa nilai/grant usaha; aktivasi hanya melalui F0-B independen.
CREATE TABLE sales_reservation_policies (
 id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id),
 scope_type varchar(16) NOT NULL CHECK(scope_type IN('COMPANY')), scope_id uuid NOT NULL,
 timing varchar(16) NOT NULL CHECK(timing='ON_CONFIRM'),
 expiry_mode varchar(24) NOT NULL CHECK(expiry_mode IN('MANUAL_RELEASE','FIXED_DURATION')),
 expiry_seconds integer,
 CHECK((expiry_mode='MANUAL_RELEASE' AND expiry_seconds IS NULL) OR (expiry_mode='FIXED_DURATION' AND expiry_seconds IS NOT NULL AND expiry_seconds>0)),
 effective_from timestamptz NOT NULL, effective_to timestamptz, active boolean NOT NULL DEFAULT false,
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 1000), approval_request_id uuid, deactivation_request_id uuid,
 version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0), created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
 UNIQUE(company_id,id), FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id),
 FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id),
 FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id),
 FOREIGN KEY(company_id,deactivation_request_id) REFERENCES approval_requests(company_id,id),
 CHECK(effective_to IS NULL OR effective_to>effective_from),
 CHECK((NOT active AND approval_request_id IS NULL AND deactivation_request_id IS NULL) OR
 (approval_request_id IS NOT NULL AND ((active AND deactivation_request_id IS NULL) OR (NOT active AND deactivation_request_id IS NOT NULL))))
);
CREATE INDEX sales_reservation_policies_effective_idx ON sales_reservation_policies(company_id,scope_type,scope_id,effective_from,effective_to) WHERE active;
CREATE FUNCTION guard_sales_reservation_policy() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE request_id uuid; expected_action_code text;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Limit history is immutable' USING ERRCODE='23514'; END IF;
 IF (NEW.scope_type='COMPANY' AND NEW.scope_id<>NEW.company_id)
 OR (NEW.scope_type='BRANCH' AND NOT EXISTS(SELECT 1 FROM branches WHERE company_id=NEW.company_id AND id=NEW.scope_id))
 OR (NEW.scope_type='ROLE' AND NOT EXISTS(SELECT 1 FROM roles WHERE company_id=NEW.company_id AND id=NEW.scope_id))
 OR (NEW.scope_type='USER' AND NOT EXISTS(SELECT 1 FROM users WHERE company_id=NEW.company_id AND id=NEW.scope_id))
 THEN RAISE EXCEPTION 'Limit scope is outside company' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' THEN
   IF NEW.active OR NEW.approval_request_id IS NOT NULL OR NEW.deactivation_request_id IS NOT NULL OR NEW.version_no<>1 THEN RAISE EXCEPTION 'Limit starts as unapproved draft' USING ERRCODE='23514'; END IF;
 ELSE
   IF OLD.deactivation_request_id IS NOT NULL OR NEW.active=OLD.active OR NEW.version_no<>OLD.version_no+1 OR
   (NEW.id,NEW.company_id,NEW.scope_type,NEW.scope_id,NEW.timing,NEW.expiry_mode,NEW.expiry_seconds,NEW.effective_from,NEW.effective_to,NEW.reason,NEW.created_at,NEW.created_by)
   IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.scope_type,OLD.scope_id,OLD.timing,OLD.expiry_mode,OLD.expiry_seconds,OLD.effective_from,OLD.effective_to,OLD.reason,OLD.created_at,OLD.created_by)
   THEN RAISE EXCEPTION 'Limit draft/active values are immutable; use a new approved configuration' USING ERRCODE='23514'; END IF;
   IF NEW.active THEN
     request_id:=NEW.approval_request_id; expected_action_code:='sales.reservation_policy.activate';
     IF OLD.approval_request_id IS NOT NULL OR NEW.deactivation_request_id IS NOT NULL THEN RAISE EXCEPTION 'Invalid limit activation lineage' USING ERRCODE='23514'; END IF;
   ELSE
     request_id:=NEW.deactivation_request_id; expected_action_code:='sales.reservation_policy.deactivate';
     IF NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id THEN RAISE EXCEPTION 'Activation history is immutable' USING ERRCODE='23514'; END IF;
   END IF;
   IF NOT EXISTS(SELECT 1 FROM approval_requests r JOIN approval_actions a ON a.company_id=r.company_id AND a.approval_request_id=r.id
      WHERE r.company_id=NEW.company_id AND r.id=request_id AND r.subject_type='sales.reservation_policy'
      AND r.subject_id=NEW.id AND r.action_code=expected_action_code AND r.subject_version_no=OLD.version_no
      AND r.status='PENDING' AND a.action='APPROVE' AND a.actor_id<>r.requested_by)
   THEN RAISE EXCEPTION 'Independent canonical approval is required' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER sales_reservation_policy_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_reservation_policies FOR EACH ROW EXECUTE FUNCTION guard_sales_reservation_policy();

INSERT INTO permissions(id,code,module,action,description,sensitive)
VALUES('9278368e-fd8a-45b0-ab69-eb7a6c1683da','sales.reservation.configure','sales.reservation','configure','Kelola konfigurasi reservasi Sales melalui persetujuan independen',true),
('2480686f-78c4-4e5d-86f2-b3a91628ac69','sales.order.cancel','sales.order','cancel','Batalkan pesanan sebelum posting dan lepaskan reservasinya',true)
ON CONFLICT(code) DO NOTHING;
