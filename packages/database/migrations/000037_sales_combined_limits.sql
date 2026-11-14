-- SB-03/06: konfigurasi nominal, tidak memasukkan limit atau grant usaha/DEMO.
CREATE TABLE sales_manual_limits (
 id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id),
 scope_type varchar(16) NOT NULL CHECK(scope_type IN('COMPANY','BRANCH','ROLE','USER')), scope_id uuid NOT NULL,
 allowance_amount numeric(19,2) NOT NULL CHECK(allowance_amount>=0), currency_code varchar(3) NOT NULL DEFAULT 'IDR' CHECK(currency_code='IDR'),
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
CREATE INDEX sales_manual_limits_effective_idx ON sales_manual_limits(company_id,scope_type,scope_id,effective_from,effective_to) WHERE active;
CREATE FUNCTION guard_sales_manual_limit() RETURNS trigger LANGUAGE plpgsql AS $$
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
   (NEW.id,NEW.company_id,NEW.scope_type,NEW.scope_id,NEW.allowance_amount,NEW.currency_code,NEW.effective_from,NEW.effective_to,NEW.reason,NEW.created_at,NEW.created_by)
   IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.scope_type,OLD.scope_id,OLD.allowance_amount,OLD.currency_code,OLD.effective_from,OLD.effective_to,OLD.reason,OLD.created_at,OLD.created_by)
   THEN RAISE EXCEPTION 'Limit draft/active values are immutable; use a new approved configuration' USING ERRCODE='23514'; END IF;
   IF NEW.active THEN
     request_id:=NEW.approval_request_id; expected_action_code:='pricing.manual_limit.activate';
     IF OLD.approval_request_id IS NOT NULL OR NEW.deactivation_request_id IS NOT NULL THEN RAISE EXCEPTION 'Invalid limit activation lineage' USING ERRCODE='23514'; END IF;
   ELSE
     request_id:=NEW.deactivation_request_id; expected_action_code:='pricing.manual_limit.deactivate';
     IF NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id THEN RAISE EXCEPTION 'Activation history is immutable' USING ERRCODE='23514'; END IF;
   END IF;
   IF NOT EXISTS(SELECT 1 FROM approval_requests r JOIN approval_actions a ON a.company_id=r.company_id AND a.approval_request_id=r.id
      WHERE r.company_id=NEW.company_id AND r.id=request_id AND r.subject_type='sales.manual_limit'
      AND r.subject_id=NEW.id AND r.action_code=expected_action_code AND r.subject_version_no=OLD.version_no
      AND r.status='PENDING' AND a.action='APPROVE' AND a.actor_id<>r.requested_by)
   THEN RAISE EXCEPTION 'Independent canonical approval is required' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER sales_manual_limit_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_manual_limits FOR EACH ROW EXECUTE FUNCTION guard_sales_manual_limit();
