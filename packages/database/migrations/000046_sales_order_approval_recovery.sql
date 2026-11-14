-- DEC001/002, L025-APR-REC-01. Hanya struktur dan katalog; tidak ada grant/default usaha.
INSERT INTO permissions(id,code,module,action,description,sensitive)
VALUES('0de9b7da-290a-47fd-bbd6-069f9f35b946','sales.order.approve','sales.order','approve','Persetujuan pesanan oleh checker independen',true)
ON CONFLICT(code) DO NOTHING;

CREATE TABLE sales_order_approval_attempts (
 id uuid PRIMARY KEY,company_id uuid NOT NULL,sales_order_id uuid NOT NULL,
 source_version integer NOT NULL CHECK(source_version>0),pending_version integer NOT NULL CHECK(pending_version=source_version+1),
 proposal_id uuid NOT NULL,maker_id uuid NOT NULL,maker_session_id uuid NOT NULL,maker_security_epoch integer NOT NULL CHECK(maker_security_epoch>0),
 branch_id uuid NOT NULL,warehouse_id uuid NOT NULL,counter_id uuid NOT NULL,
 snapshot_json jsonb NOT NULL CHECK(jsonb_typeof(snapshot_json)='object'),snapshot_hash char(64) NOT NULL CHECK(snapshot_hash ~ '^[a-f0-9]{64}$'),
 attempt_txid bigint NOT NULL DEFAULT txid_current(),created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(company_id,id),UNIQUE(company_id,proposal_id),UNIQUE(company_id,sales_order_id,pending_version),
 FOREIGN KEY(company_id,sales_order_id) REFERENCES sales_orders(company_id,id),
 FOREIGN KEY(company_id,proposal_id) REFERENCES sales_manual_price_proposals(company_id,id),
 FOREIGN KEY(company_id,maker_id) REFERENCES users(company_id,id),FOREIGN KEY(company_id,maker_session_id) REFERENCES user_sessions(company_id,id),
 FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id),FOREIGN KEY(company_id,warehouse_id) REFERENCES warehouses(company_id,id),FOREIGN KEY(company_id,counter_id) REFERENCES counters(company_id,id)
);
CREATE TABLE sales_order_approval_bindings (
 company_id uuid NOT NULL,attempt_id uuid NOT NULL,approval_request_id uuid NOT NULL,binding_txid bigint NOT NULL DEFAULT txid_current(),created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,attempt_id),UNIQUE(company_id,approval_request_id),
 FOREIGN KEY(company_id,attempt_id) REFERENCES sales_order_approval_attempts(company_id,id),FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id)
);
CREATE TABLE sales_order_approval_outcomes (
 id uuid PRIMARY KEY,company_id uuid NOT NULL,attempt_id uuid NOT NULL,approval_request_id uuid NOT NULL,sales_order_id uuid NOT NULL,
 order_version_before integer NOT NULL CHECK(order_version_before>0),order_version_after integer NOT NULL CHECK(order_version_after=order_version_before+1),
 resolution varchar(8) NOT NULL CHECK(resolution IN('APPROVE','RETURN','REVISE','CANCEL')),
 actor_id uuid NOT NULL,actor_session_id uuid NOT NULL,note text NOT NULL CHECK(length(btrim(note)) BETWEEN 1 AND 2000),
 snapshot_json jsonb NOT NULL,result_json jsonb NOT NULL CHECK(jsonb_typeof(result_json)='object'),outcome_txid bigint NOT NULL DEFAULT txid_current(),created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(company_id,id),UNIQUE(company_id,attempt_id),FOREIGN KEY(company_id,attempt_id) REFERENCES sales_order_approval_attempts(company_id,id),
 FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id),FOREIGN KEY(company_id,sales_order_id) REFERENCES sales_orders(company_id,id),
 FOREIGN KEY(company_id,actor_id) REFERENCES users(company_id,id),FOREIGN KEY(company_id,actor_session_id) REFERENCES user_sessions(company_id,id)
);
CREATE FUNCTION guard_sales_order_approval_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a sales_order_approval_attempts%ROWTYPE; r approval_requests%ROWTYPE; marker jsonb;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Sales approval history is immutable' USING ERRCODE='23514'; END IF;
 SELECT shobj_description(oid,'pg_database')::jsonb INTO marker FROM pg_database WHERE datname=current_database();
 IF marker->>'purpose' IS DISTINCT FROM 'local024-draft-disposable' THEN RAISE EXCEPTION 'Sales approval demo target required' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='sales_order_approval_attempts' THEN
  IF NEW.attempt_txid<>txid_current() OR NOT EXISTS(SELECT 1 FROM sales_orders o JOIN sales_manual_price_proposals p ON p.company_id=o.company_id AND p.sales_order_id=o.id
   JOIN user_sessions s ON s.company_id=p.company_id AND s.id=p.maker_session_id JOIN users u ON u.company_id=s.company_id AND u.id=s.user_id
   WHERE o.company_id=NEW.company_id AND o.id=NEW.sales_order_id AND o.status IN('DRAFT','RETURNED') AND o.version_no=NEW.source_version
   AND o.payment_status='NOT_STARTED' AND o.posted_at IS NULL AND o.posted_by IS NULL AND o.settlement_intent='CASH' AND o.fulfillment_type='PICKUP'
   AND p.id=NEW.proposal_id AND p.order_version=NEW.source_version AND p.created_by=NEW.maker_id AND p.maker_session_id=NEW.maker_session_id AND p.maker_security_epoch=NEW.maker_security_epoch
   AND p.branch_id=NEW.branch_id AND p.warehouse_id=NEW.warehouse_id AND p.counter_id=NEW.counter_id AND p.snapshot_hash=NEW.snapshot_json->>'proposal_hash'
   AND p.snapshot_json->>'approval_required'='true' AND s.user_id=p.created_by AND s.security_epoch=p.maker_security_epoch AND s.status='ACTIVE' AND s.revoked_at IS NULL
   AND s.absolute_expires_at>now() AND s.idle_expires_at>now() AND u.active AND u.account_status='ACTIVE' AND u.deleted_at IS NULL)
   THEN RAISE EXCEPTION 'Sales attempt source binding is invalid' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT * INTO a FROM sales_order_approval_attempts WHERE company_id=NEW.company_id AND id=NEW.attempt_id;
  SELECT * INTO r FROM approval_requests WHERE company_id=NEW.company_id AND id=NEW.approval_request_id;
  IF a.id IS NULL OR r.id IS NULL OR r.subject_type<>'sales.order_confirmation' OR r.action_code<>'sales.order.approve' OR r.subject_id<>a.id OR r.subject_version_no<>a.pending_version
   OR r.requested_by<>a.maker_id OR r.scope_type<>'COUNTER' OR r.scope_id<>a.counter_id
   OR r.proposed_payload_json IS DISTINCT FROM jsonb_build_object('attempt_id',a.id,'proposal_id',a.proposal_id,'snapshot_hash',a.snapshot_hash)
  THEN RAISE EXCEPTION 'Sales request binding is invalid' USING ERRCODE='23514'; END IF;
  IF TG_TABLE_NAME='sales_order_approval_bindings' THEN
   IF NEW.binding_txid<>txid_current() OR a.attempt_txid<>txid_current() OR r.status<>'PENDING' THEN RAISE EXCEPTION 'Binding must be atomic with attempt' USING ERRCODE='23514'; END IF;
  ELSE
   IF NEW.outcome_txid<>txid_current() OR NEW.sales_order_id<>a.sales_order_id OR NEW.order_version_before<>a.pending_version
    OR NOT EXISTS(SELECT 1 FROM sales_order_approval_bindings b WHERE b.company_id=NEW.company_id AND b.attempt_id=a.id AND b.approval_request_id=r.id)
    OR NOT EXISTS(SELECT 1 FROM sales_orders o WHERE o.company_id=NEW.company_id AND o.id=a.sales_order_id AND o.status='PENDING_APPROVAL' AND o.version_no=a.pending_version AND o.payment_status='NOT_STARTED' AND o.posted_at IS NULL AND o.posted_by IS NULL)
   THEN RAISE EXCEPTION 'Outcome must bind the pending order version' USING ERRCODE='23514'; END IF;
   IF NEW.resolution IN('APPROVE','RETURN') THEN
    IF r.status NOT IN('PENDING','IN_REVIEW') OR NEW.actor_id=a.maker_id OR NOT EXISTS(SELECT 1 FROM approval_actions x WHERE x.company_id=r.company_id AND x.approval_request_id=r.id AND x.actor_id=NEW.actor_id AND x.action=NEW.resolution AND x.step_no=r.current_step_no AND x.request_version_before=r.version_no)
     THEN RAISE EXCEPTION 'Canonical independent approval action required' USING ERRCODE='23514'; END IF;
   ELSIF r.status NOT IN('REJECTED','CANCELLED','EXPIRED') THEN RAISE EXCEPTION 'Terminal request required for recovery' USING ERRCODE='23514'; END IF;
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER sales_order_attempt_history BEFORE INSERT OR UPDATE OR DELETE ON sales_order_approval_attempts FOR EACH ROW EXECUTE FUNCTION guard_sales_order_approval_history();
CREATE TRIGGER sales_order_binding_history BEFORE INSERT OR UPDATE OR DELETE ON sales_order_approval_bindings FOR EACH ROW EXECUTE FUNCTION guard_sales_order_approval_history();
CREATE TRIGGER sales_order_outcome_history BEFORE INSERT OR UPDATE OR DELETE ON sales_order_approval_outcomes FOR EACH ROW EXECUTE FUNCTION guard_sales_order_approval_history();

CREATE FUNCTION check_sales_order_approval_commit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a sales_order_approval_attempts%ROWTYPE; target text;
BEGIN
 IF TG_TABLE_NAME='sales_order_approval_attempts' THEN
  IF NOT EXISTS(SELECT 1 FROM sales_order_approval_bindings b JOIN approval_requests r ON r.company_id=b.company_id AND r.id=b.approval_request_id JOIN sales_orders o ON o.company_id=NEW.company_id AND o.id=NEW.sales_order_id
   WHERE b.company_id=NEW.company_id AND b.attempt_id=NEW.id AND r.status='PENDING' AND o.status='PENDING_APPROVAL' AND o.version_no=NEW.pending_version)
  THEN RAISE EXCEPTION 'Pending order, request and attempt must commit together' USING ERRCODE='23514'; END IF;
 ELSE
  target:=CASE NEW.resolution WHEN 'APPROVE' THEN 'APPROVED' WHEN 'CANCEL' THEN 'CANCELLED' ELSE 'RETURNED' END;
  IF NOT EXISTS(SELECT 1 FROM sales_orders o JOIN approval_requests r ON r.company_id=o.company_id AND r.id=NEW.approval_request_id
   WHERE o.company_id=NEW.company_id AND o.id=NEW.sales_order_id AND o.status=target AND o.version_no=NEW.order_version_after
    AND NEW.result_json->>'id'=o.id::text AND NEW.result_json->>'status'=o.status AND (NEW.result_json->>'version_no')::integer=o.version_no
    AND ((NEW.resolution='APPROVE' AND r.status='APPROVED') OR (NEW.resolution='RETURN' AND r.status='RETURNED') OR (NEW.resolution IN('REVISE','CANCEL') AND r.status IN('REJECTED','CANCELLED','EXPIRED'))))
  THEN RAISE EXCEPTION 'Order outcome and canonical request must commit together' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER sales_order_attempt_commit AFTER INSERT ON sales_order_approval_attempts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_sales_order_approval_commit();
CREATE CONSTRAINT TRIGGER sales_order_outcome_commit AFTER INSERT ON sales_order_approval_outcomes DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_sales_order_approval_commit();

CREATE OR REPLACE FUNCTION guard_sales_demo_confirm_header() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE witness sales_order_confirmations%ROWTYPE; marker jsonb; manual jsonb; cancelled sales_order_cancellations%ROWTYPE; attempt sales_order_approval_attempts%ROWTYPE; outcome sales_order_approval_outcomes%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'sales history is preserved' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' AND NEW.status<>'DRAFT' THEN RAISE EXCEPTION 'sales writer is unavailable' USING ERRCODE='23514'; END IF;
  IF NEW.posted_at IS NOT NULL OR NEW.posted_by IS NOT NULL THEN
    RAISE EXCEPTION 'sales posting is unavailable' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.status IN('DRAFT','RETURNED') AND NEW.status='PENDING_APPROVAL' THEN
      SELECT * INTO attempt FROM sales_order_approval_attempts WHERE company_id=NEW.company_id AND sales_order_id=NEW.id AND pending_version=NEW.version_no;
      IF attempt.id IS NULL OR attempt.attempt_txid<>txid_current() OR attempt.source_version<>OLD.version_no OR NEW.updated_by<>attempt.maker_id
        OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by'])
      THEN RAISE EXCEPTION 'Pending requires an atomic unchanged order attempt' USING ERRCODE='23514'; END IF;
      RETURN NEW;
    END IF;
    IF OLD.status='PENDING_APPROVAL' AND NEW.status IN('RETURNED','APPROVED','CANCELLED') THEN
      SELECT * INTO outcome FROM sales_order_approval_outcomes WHERE company_id=NEW.company_id AND sales_order_id=NEW.id AND order_version_before=OLD.version_no;
      IF outcome.id IS NULL OR outcome.outcome_txid<>txid_current() OR outcome.order_version_after<>NEW.version_no OR outcome.actor_id<>NEW.updated_by
        OR NEW.status IS DISTINCT FROM outcome.result_json->>'status' OR NEW.payment_status<>'NOT_STARTED' OR NEW.posted_at IS NOT NULL OR NEW.posted_by IS NOT NULL
      THEN RAISE EXCEPTION 'Pending outcome witness required' USING ERRCODE='23514'; END IF;
      IF outcome.resolution='APPROVE' THEN
        IF NEW.status<>'APPROVED' OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by','subtotal','discount_total','tax_total','fee_total','rounding_adjustment','grand_total']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by','subtotal','discount_total','tax_total','fee_total','rounding_adjustment','grand_total'])
          OR NEW.subtotal IS DISTINCT FROM (outcome.snapshot_json->'snapshot'->'totals'->>'subtotal')::numeric
          OR NEW.discount_total IS DISTINCT FROM (outcome.snapshot_json->'snapshot'->'totals'->>'discount_total')::numeric
          OR NEW.tax_total IS DISTINCT FROM (outcome.snapshot_json->'snapshot'->'totals'->>'tax_total')::numeric
          OR NEW.fee_total IS DISTINCT FROM (outcome.snapshot_json->'snapshot'->'totals'->>'fee_total')::numeric
          OR NEW.rounding_adjustment IS DISTINCT FROM (outcome.snapshot_json->'snapshot'->'totals'->>'rounding_adjustment')::numeric
          OR NEW.grand_total IS DISTINCT FROM (outcome.snapshot_json->'snapshot'->'totals'->>'grand_total')::numeric
        THEN RAISE EXCEPTION 'Approved values must match canonical checked outcome' USING ERRCODE='23514'; END IF;
      ELSIF outcome.resolution='CANCEL' THEN
        SELECT * INTO cancelled FROM sales_order_cancellations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id;
        IF NEW.status<>'CANCELLED' OR cancelled.id IS NULL OR cancelled.cancellation_txid<>txid_current() OR cancelled.actor_id<>NEW.cancelled_by OR cancelled.actor_id<>NEW.updated_by OR cancelled.reason_code_id<>NEW.cancel_reason_code_id OR cancelled.cancelled_at IS DISTINCT FROM NEW.cancelled_at
          OR cancelled.order_version_before<>OLD.version_no OR cancelled.order_version_after<>NEW.version_no
          OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by','cancelled_at','cancelled_by','cancel_reason_code_id']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by','cancelled_at','cancelled_by','cancel_reason_code_id'])
        THEN RAISE EXCEPTION 'Recovery cancellation witness required' USING ERRCODE='23514'; END IF;
      ELSIF NEW.status<>'RETURNED' OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by']) THEN
        RAISE EXCEPTION 'Return/revise cannot change commercial values' USING ERRCODE='23514';
      END IF;
      IF EXISTS(SELECT 1 FROM stock_reservations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id AND status IN('ACTIVE','PARTIAL')) THEN RAISE EXCEPTION 'Pending pickup cannot retain reservations' USING ERRCODE='23514'; END IF;
      RETURN NEW;
    END IF;
    IF OLD.status IN ('DRAFT','RETURNED') AND NEW.status='CONFIRMED' THEN
      SELECT shobj_description(oid,'pg_database')::jsonb INTO marker FROM pg_database WHERE datname=current_database();
      SELECT * INTO witness FROM sales_order_confirmations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id;
      IF marker->>'purpose' IS DISTINCT FROM 'local024-draft-disposable'
        OR witness.id IS NULL OR witness.confirmation_txid<>txid_current()
        OR witness.order_version_before<>OLD.version_no OR witness.order_version_after<>NEW.version_no
        OR witness.actor_id IS DISTINCT FROM NEW.updated_by
        OR NEW.settlement_intent IS DISTINCT FROM 'CASH'
        OR NEW.fulfillment_type NOT IN('PICKUP','DELIVERY') OR NEW.payment_status<>'NOT_STARTED'
        OR (NEW.customer_id IS NULL AND coalesce(witness.snapshot_json->'customer_binding','null'::jsonb)<>'null'::jsonb)
        OR (NEW.customer_id IS NOT NULL AND (
          NOT EXISTS(SELECT 1 FROM customers c JOIN customer_types t ON t.company_id=c.company_id AND t.id=c.customer_type_id
            WHERE c.company_id=NEW.company_id AND c.id=NEW.customer_id AND c.active AND c.deleted_at IS NULL AND t.active AND t.deleted_at IS NULL
              AND witness.snapshot_json->'customer_binding'->>'id'=c.id::text
              AND (witness.snapshot_json->'customer_binding'->>'version_no')::integer=c.version_no
              AND witness.snapshot_json->'customer_binding'->>'customer_type_id'=t.id::text
              AND (witness.snapshot_json->'customer_binding'->>'customer_type_version_no')::integer=t.version_no)
          OR jsonb_typeof(witness.snapshot_json->'lines') IS DISTINCT FROM 'array'
          OR jsonb_array_length(witness.snapshot_json->'lines')<>(SELECT count(*) FROM sales_order_items WHERE company_id=NEW.company_id AND sales_order_id=NEW.id)
          OR EXISTS(SELECT 1 FROM jsonb_array_elements(witness.snapshot_json->'lines') l
            WHERE l->'quote'->'context'->>'customer_id' IS DISTINCT FROM NEW.customer_id::text
              OR l->'quote'->'context'->>'customer_type_id' IS DISTINCT FROM witness.snapshot_json->'customer_binding'->>'customer_type_id')))
        OR NEW.fee_total<>0
        OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by']) IS DISTINCT FROM
           (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by']) THEN
        RAISE EXCEPTION 'demo confirm witness or unchanged business fields required' USING ERRCODE='23514';
      END IF;
      IF NEW.fulfillment_type='DELIVERY' THEN
        IF jsonb_typeof(witness.snapshot_json->'reservations') IS DISTINCT FROM 'array'
          OR jsonb_array_length(witness.snapshot_json->'reservations')<1
          OR jsonb_typeof(witness.result_json->'reservation_ids') IS DISTINCT FROM 'array'
          OR jsonb_array_length(witness.result_json->'reservation_ids')<>jsonb_array_length(witness.snapshot_json->'reservations')
          OR jsonb_array_length(witness.snapshot_json->'reservations')<>(SELECT count(*) FROM sales_order_items WHERE company_id=NEW.company_id AND sales_order_id=NEW.id)
          OR (SELECT count(*) FROM stock_reservations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id AND status='ACTIVE' AND reservation_txid=txid_current())<>jsonb_array_length(witness.snapshot_json->'reservations')
          OR EXISTS(SELECT 1 FROM stock_reservations r WHERE r.company_id=NEW.company_id AND r.sales_order_id=NEW.id AND NOT(witness.result_json->'reservation_ids' ? r.id::text))
        THEN RAISE EXCEPTION 'Every delivery line must be reserved atomically' USING ERRCODE='23514'; END IF;
      ELSIF EXISTS(SELECT 1 FROM stock_reservations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id) THEN
        RAISE EXCEPTION 'Pickup cannot reserve stock' USING ERRCODE='23514';
      END IF;
      manual:=witness.snapshot_json->'manual_price';
      IF (manual IS NOT NULL AND manual<>'null'::jsonb) THEN
        IF jsonb_typeof(manual)<>'object' OR NOT EXISTS(
          SELECT 1 FROM sales_manual_price_applications a JOIN sales_manual_price_proposals p
            ON p.company_id=a.company_id AND p.id=a.proposal_id
          WHERE a.company_id=NEW.company_id AND a.sales_order_id=NEW.id AND a.order_version_after=OLD.version_no
            AND a.id::text=manual->>'application_id' AND p.id::text=manual->>'proposal_id'
            AND a.snapshot_hash=manual->>'proposal_snapshot_hash' AND p.snapshot_hash=a.snapshot_hash
            AND p.order_version=a.order_version_before AND a.order_version_after=a.order_version_before+1
            AND (manual->>'order_version_after')::integer=a.order_version_after
            AND (manual->>'order_version_before')::integer=a.order_version_before
            AND (p.snapshot_json->'totals'->>'grand_total')::numeric=NEW.grand_total
            AND (p.snapshot_json->'totals'->>'discount_total')::numeric=NEW.discount_total
        ) THEN RAISE EXCEPTION 'manual confirm requires canonical application witness' USING ERRCODE='23514'; END IF;
      ELSIF NEW.discount_total<>0 THEN
        RAISE EXCEPTION 'discount confirm requires canonical application witness' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END IF;
    IF OLD.status IN('DRAFT','CONFIRMED','APPROVED') AND NEW.status='CANCELLED' THEN
      SELECT shobj_description(oid,'pg_database')::jsonb INTO marker FROM pg_database WHERE datname=current_database();
      SELECT * INTO cancelled FROM sales_order_cancellations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id;
      IF marker->>'purpose' IS DISTINCT FROM 'local024-draft-disposable' OR cancelled.id IS NULL OR cancelled.cancellation_txid<>txid_current()
        OR cancelled.order_version_before<>OLD.version_no OR cancelled.order_version_after<>NEW.version_no
        OR NEW.cancelled_at IS DISTINCT FROM cancelled.cancelled_at OR NEW.cancelled_by IS DISTINCT FROM cancelled.actor_id
        OR NEW.cancel_reason_code_id IS DISTINCT FROM cancelled.reason_code_id OR NEW.updated_by IS DISTINCT FROM cancelled.actor_id
        OR NEW.payment_status<>'NOT_STARTED' OR NEW.posted_at IS NOT NULL OR NEW.posted_by IS NOT NULL
        OR EXISTS(SELECT 1 FROM stock_reservations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id AND status IN('ACTIVE','PARTIAL'))
        OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by','cancelled_at','cancelled_by','cancel_reason_code_id']) IS DISTINCT FROM
           (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by','cancelled_at','cancelled_by','cancel_reason_code_id'])
      THEN RAISE EXCEPTION 'Sales cancellation requires atomic release witness and unchanged business fields' USING ERRCODE='23514'; END IF;
      RETURN NEW;
    END IF;
    IF OLD.status NOT IN ('DRAFT','RETURNED') OR NEW.status<>OLD.status
      OR NEW.id<>OLD.id OR NEW.company_id<>OLD.company_id OR NEW.branch_id<>OLD.branch_id
      OR NEW.document_no<>OLD.document_no OR NEW.created_by<>OLD.created_by OR NEW.created_at<>OLD.created_at THEN
      RAISE EXCEPTION 'sales writer is unavailable or immutable identity changed' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION guard_sales_read_foundation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_status text; parent_branch uuid; location_branch uuid; location_kind text; outcome sales_order_approval_outcomes%ROWTYPE; item jsonb;
BEGIN
  IF TG_TABLE_NAME='sales_orders' THEN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'sales history is preserved' USING ERRCODE='23514'; END IF;
    IF TG_OP='INSERT' AND NEW.status<>'DRAFT' THEN RAISE EXCEPTION 'sales writer is unavailable' USING ERRCODE='23514'; END IF;
    IF TG_OP='UPDATE' AND (OLD.status NOT IN ('DRAFT','RETURNED') OR NEW.status<>OLD.status
      OR NEW.id<>OLD.id OR NEW.company_id<>OLD.company_id OR NEW.branch_id<>OLD.branch_id
      OR NEW.document_no<>OLD.document_no OR NEW.created_by<>OLD.created_by OR NEW.created_at<>OLD.created_at) THEN
      RAISE EXCEPTION 'sales writer is unavailable or immutable identity changed' USING ERRCODE='23514';
    END IF;
    IF NEW.posted_at IS NOT NULL OR NEW.posted_by IS NOT NULL THEN RAISE EXCEPTION 'sales posting is unavailable' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  SELECT status,branch_id INTO parent_status,parent_branch FROM sales_orders
    WHERE company_id=COALESCE(NEW.company_id,OLD.company_id) AND id=COALESCE(NEW.sales_order_id,OLD.sales_order_id) FOR SHARE;
  IF parent_status='PENDING_APPROVAL' AND TG_TABLE_NAME='sales_order_items' AND TG_OP='UPDATE' THEN
    SELECT * INTO outcome FROM sales_order_approval_outcomes WHERE company_id=NEW.company_id AND sales_order_id=NEW.sales_order_id AND resolution='APPROVE' AND outcome_txid=txid_current();
    SELECT l INTO item FROM jsonb_array_elements(outcome.snapshot_json->'snapshot'->'lines') l WHERE l->>'line_id'=NEW.id::text;
    IF outcome.id IS NULL OR item IS NULL
      OR (to_jsonb(NEW)-ARRAY['list_price','selling_price','minimum_price_snapshot','discount_amount','tax_amount','line_total']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['list_price','selling_price','minimum_price_snapshot','discount_amount','tax_amount','line_total'])
      OR NEW.list_price IS DISTINCT FROM (item->'original'->>'selling_price')::numeric OR NEW.minimum_price_snapshot IS DISTINCT FROM (item->'original'->>'minimum_price')::numeric
      OR NEW.selling_price IS DISTINCT FROM (item->>'proposed_price')::numeric
      OR NEW.discount_amount IS DISTINCT FROM (item->'calculation'->>'line_discount_amount')::numeric+(item->'calculation'->>'invoice_discount_allocated_amount')::numeric
      OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(outcome.snapshot_json->'snapshot'->'totals'->'lines') WITH ORDINALITY t(v,n) WHERE n=NEW.line_no AND (v->>'tax_amount')::numeric=NEW.tax_amount AND (v->>'line_total')::numeric=NEW.line_total)
    THEN RAISE EXCEPTION 'Pending line needs exact canonical approval outcome' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF parent_status IS NULL OR parent_status NOT IN ('DRAFT','RETURNED') THEN
    RAISE EXCEPTION 'sales lines are immutable' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  IF TG_OP='UPDATE' AND (NEW.id<>OLD.id OR NEW.company_id<>OLD.company_id OR NEW.sales_order_id<>OLD.sales_order_id OR NEW.created_at<>OLD.created_at) THEN
    RAISE EXCEPTION 'sales line identity is immutable' USING ERRCODE='23514';
  END IF;
  IF TG_TABLE_NAME='sales_order_items' THEN
    SELECT branch_id,location_type INTO location_branch,location_kind FROM stock_locations WHERE company_id=NEW.company_id AND id=NEW.stock_location_id;
    IF location_kind<>'WAREHOUSE' OR location_branch IS DISTINCT FROM parent_branch THEN
      RAISE EXCEPTION 'sales source belongs to another branch' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION guard_sales_manual_price_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE proposal sales_manual_price_proposals%ROWTYPE;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Manual price evidence is immutable' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='sales_manual_price_proposals' THEN
   IF NOT EXISTS(SELECT 1 FROM sales_orders o WHERE o.company_id=NEW.company_id AND o.id=NEW.sales_order_id
      AND o.status IN('DRAFT','RETURNED') AND o.version_no=NEW.order_version AND o.branch_id=NEW.branch_id AND o.counter_id=NEW.counter_id)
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
      AND o.id=NEW.sales_order_id AND o.status IN('DRAFT','RETURNED') AND o.version_no=NEW.order_version_after)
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
