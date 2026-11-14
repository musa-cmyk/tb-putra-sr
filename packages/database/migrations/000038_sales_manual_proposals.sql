-- SB-01..06: hanya struktur/histori lokal; tidak ada akun, grant, harga atau konfigurasi usaha.
-- id action sudah global-unique; index pasangan menegakkan FK company-safe domain baru.
CREATE UNIQUE INDEX approval_actions_company_identity_fk_idx ON approval_actions(company_id,id);
CREATE TABLE sales_manual_price_proposals (
 id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id), sales_order_id uuid NOT NULL,
 order_version integer NOT NULL CHECK(order_version>0), branch_id uuid NOT NULL, warehouse_id uuid NOT NULL, counter_id uuid NOT NULL,
 maker_session_id uuid NOT NULL, maker_security_epoch integer NOT NULL CHECK(maker_security_epoch>0),
 input_json jsonb NOT NULL CHECK(jsonb_typeof(input_json)='object'), snapshot_json jsonb NOT NULL CHECK(jsonb_typeof(snapshot_json)='object'),
 snapshot_hash char(64) NOT NULL CHECK(snapshot_hash ~ '^[a-f0-9]{64}$'), created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
 UNIQUE(company_id,id), FOREIGN KEY(company_id,sales_order_id) REFERENCES sales_orders(company_id,id),
 FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id), FOREIGN KEY(company_id,warehouse_id) REFERENCES warehouses(company_id,id),
 FOREIGN KEY(company_id,counter_id) REFERENCES counters(company_id,id), FOREIGN KEY(company_id,maker_session_id) REFERENCES user_sessions(company_id,id),
 FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id)
);
CREATE INDEX sales_manual_proposals_order_idx ON sales_manual_price_proposals(company_id,sales_order_id,order_version,created_at);
CREATE TABLE sales_manual_price_applications (
 id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id), proposal_id uuid NOT NULL UNIQUE, sales_order_id uuid NOT NULL,
 order_version_before integer NOT NULL CHECK(order_version_before>0), order_version_after integer NOT NULL,
 snapshot_hash char(64) NOT NULL CHECK(snapshot_hash ~ '^[a-f0-9]{64}$'), approval_request_id uuid, approval_action_id uuid,
 result_json jsonb NOT NULL CHECK(jsonb_typeof(result_json)='object'), applied_at timestamptz NOT NULL DEFAULT now(), applied_by uuid NOT NULL,
 UNIQUE(company_id,id), FOREIGN KEY(company_id,proposal_id) REFERENCES sales_manual_price_proposals(company_id,id),
 FOREIGN KEY(company_id,sales_order_id) REFERENCES sales_orders(company_id,id), FOREIGN KEY(company_id,applied_by) REFERENCES users(company_id,id),
 FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id), FOREIGN KEY(company_id,approval_action_id) REFERENCES approval_actions(company_id,id),
 CHECK(order_version_after=order_version_before+1), CHECK((approval_request_id IS NULL)=(approval_action_id IS NULL))
);
CREATE INDEX sales_manual_applications_order_idx ON sales_manual_price_applications(company_id,sales_order_id,order_version_after);
CREATE FUNCTION guard_sales_manual_price_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE proposal sales_manual_price_proposals%ROWTYPE;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Manual price evidence is immutable' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='sales_manual_price_proposals' THEN
   IF NOT EXISTS(SELECT 1 FROM sales_orders o WHERE o.company_id=NEW.company_id AND o.id=NEW.sales_order_id
      AND o.status='DRAFT' AND o.version_no=NEW.order_version AND o.branch_id=NEW.branch_id AND o.counter_id=NEW.counter_id)
      OR NOT EXISTS(SELECT 1 FROM user_sessions s JOIN users u ON u.company_id=s.company_id AND u.id=s.user_id
        WHERE s.company_id=NEW.company_id AND s.id=NEW.maker_session_id AND s.user_id=NEW.created_by
        AND s.security_epoch=NEW.maker_security_epoch AND s.status='ACTIVE' AND s.revoked_at IS NULL
        AND s.selected_branch_id=NEW.branch_id AND s.selected_warehouse_id=NEW.warehouse_id AND s.selected_counter_id=NEW.counter_id
        AND s.absolute_expires_at>now() AND s.idle_expires_at>now() AND u.active AND u.deleted_at IS NULL AND u.account_status='ACTIVE')
      OR NEW.snapshot_json->>'order_id' IS DISTINCT FROM NEW.sales_order_id::text
      OR (NEW.snapshot_json->>'order_version')::integer IS DISTINCT FROM NEW.order_version
      OR NEW.snapshot_json->>'company_id' IS DISTINCT FROM NEW.company_id::text
   THEN RAISE EXCEPTION 'Manual price snapshot/order binding is invalid' USING ERRCODE='23514'; END IF;
 ELSE
   SELECT * INTO proposal FROM sales_manual_price_proposals p WHERE p.company_id=NEW.company_id AND p.id=NEW.proposal_id;
   IF proposal.id IS NULL OR proposal.sales_order_id<>NEW.sales_order_id OR proposal.order_version<>NEW.order_version_before
      OR proposal.snapshot_hash<>NEW.snapshot_hash OR NOT EXISTS(SELECT 1 FROM sales_orders o WHERE o.company_id=NEW.company_id
      AND o.id=NEW.sales_order_id AND o.status='DRAFT' AND o.version_no=NEW.order_version_after)
   THEN RAISE EXCEPTION 'Manual price application binding is invalid' USING ERRCODE='23514'; END IF;
   IF proposal.snapshot_json->>'approval_required'='true' THEN
     IF NEW.approval_request_id IS NULL OR NOT EXISTS(SELECT 1 FROM approval_requests r JOIN approval_actions a ON a.company_id=r.company_id AND a.approval_request_id=r.id
       WHERE r.company_id=NEW.company_id AND r.id=NEW.approval_request_id AND r.subject_type='sales.manual_price'
       AND r.subject_id=proposal.id AND r.action_code='sales.manual_price.apply' AND r.status='PENDING'
       AND r.subject_version_no=proposal.order_version AND a.id=NEW.approval_action_id AND a.action='APPROVE'
       AND a.actor_id=NEW.applied_by AND a.actor_id<>proposal.created_by AND a.step_no=r.current_step_no
       AND a.request_version_before=r.version_no
       AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(r.policy_snapshot_json->'steps') step
          WHERE (step->>'allow_self_approval')::boolean OR (step->>'step_no')::integer>r.current_step_no
          OR (SELECT count(*) FROM approval_actions approved WHERE approved.company_id=r.company_id AND approved.approval_request_id=r.id
              AND approved.action='APPROVE' AND approved.step_no=(step->>'step_no')::integer
              AND approved.actor_role_id=(step->>'approver_role_id')::uuid)<(step->>'min_approvals')::integer))
     THEN RAISE EXCEPTION 'Below minimum requires independent F0-B action' USING ERRCODE='23514'; END IF;
   ELSIF NEW.approval_request_id IS NOT NULL OR NEW.applied_by<>proposal.created_by THEN
     RAISE EXCEPTION 'Ordinary manual apply belongs to proposal maker' USING ERRCODE='23514';
   END IF;
 END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER sales_manual_proposal_immutable BEFORE INSERT OR UPDATE OR DELETE ON sales_manual_price_proposals FOR EACH ROW EXECUTE FUNCTION guard_sales_manual_price_evidence();
CREATE TRIGGER sales_manual_application_immutable BEFORE INSERT OR UPDATE OR DELETE ON sales_manual_price_applications FOR EACH ROW EXECUTE FUNCTION guard_sales_manual_price_evidence();
