-- DEC001/002: approval efektif delivery memakai witness/reservasi canonical, bukan reservasi PENDING.
-- Migration46 dipertahankan; tanpa grant/config/default usaha.
CREATE OR REPLACE FUNCTION guard_sales_order_approval_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a sales_order_approval_attempts%ROWTYPE; r approval_requests%ROWTYPE; marker jsonb;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Sales approval history is immutable' USING ERRCODE='23514'; END IF;
 SELECT shobj_description(oid,'pg_database')::jsonb INTO marker FROM pg_database WHERE datname=current_database();
 IF marker->>'purpose' IS DISTINCT FROM 'local024-draft-disposable' THEN RAISE EXCEPTION 'Sales approval demo target required' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='sales_order_approval_attempts' THEN
  IF NEW.attempt_txid<>txid_current() OR NOT EXISTS(SELECT 1 FROM sales_orders o JOIN sales_manual_price_proposals p ON p.company_id=o.company_id AND p.sales_order_id=o.id
   JOIN user_sessions s ON s.company_id=p.company_id AND s.id=p.maker_session_id JOIN users u ON u.company_id=s.company_id AND u.id=s.user_id
   WHERE o.company_id=NEW.company_id AND o.id=NEW.sales_order_id AND o.status IN('DRAFT','RETURNED') AND o.version_no=NEW.source_version
   AND o.payment_status='NOT_STARTED' AND o.posted_at IS NULL AND o.posted_by IS NULL AND o.settlement_intent='CASH' AND o.fulfillment_type IN('PICKUP','DELIVERY')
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
        SELECT * INTO witness FROM sales_order_confirmations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id;
        IF witness.id IS NULL OR witness.confirmation_txid<>txid_current() OR witness.order_version_before<>OLD.version_no OR witness.order_version_after<>NEW.version_no OR witness.actor_id<>NEW.updated_by
          OR witness.snapshot_json->>'approval_attempt_id' IS DISTINCT FROM outcome.attempt_id::text
          OR witness.snapshot_json->>'approval_request_id' IS DISTINCT FROM outcome.approval_request_id::text
        THEN RAISE EXCEPTION 'Approved confirmation witness required' USING ERRCODE='23514'; END IF;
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
      IF outcome.resolution='APPROVE' AND NEW.fulfillment_type='DELIVERY' THEN
        IF jsonb_typeof(witness.snapshot_json->'reservations') IS DISTINCT FROM 'array' OR jsonb_array_length(witness.snapshot_json->'reservations')<1
          OR jsonb_array_length(witness.snapshot_json->'reservations')<>(SELECT count(*) FROM sales_order_items WHERE company_id=NEW.company_id AND sales_order_id=NEW.id)
          OR (SELECT count(*) FROM stock_reservations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id AND status='ACTIVE' AND reservation_txid=txid_current())<>jsonb_array_length(witness.snapshot_json->'reservations')
          OR EXISTS(SELECT 1 FROM stock_reservations r WHERE r.company_id=NEW.company_id AND r.sales_order_id=NEW.id AND NOT(outcome.result_json->'reservation_ids' ? r.id::text))
        THEN RAISE EXCEPTION 'Approved delivery must reserve all lines atomically' USING ERRCODE='23514'; END IF;
      ELSIF EXISTS(SELECT 1 FROM stock_reservations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id AND status IN('ACTIVE','PARTIAL')) THEN
        RAISE EXCEPTION 'Non-effective order cannot retain active reservations' USING ERRCODE='23514';
      END IF;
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

CREATE OR REPLACE FUNCTION guard_sales_reservation_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE witness sales_order_confirmations%ROWTYPE; cancelled sales_order_cancellations%ROWTYPE; config sales_reservation_policies%ROWTYPE; old_item jsonb;
BEGIN
 IF TG_OP='UPDATE' AND OLD.sales_order_id IS NOT NULL THEN
   IF (NEW.sales_order_id,NEW.sales_order_item_id,NEW.reservation_policy_id,NEW.expires_at,NEW.reservation_txid)
      IS DISTINCT FROM (OLD.sales_order_id,OLD.sales_order_item_id,OLD.reservation_policy_id,OLD.expires_at,OLD.reservation_txid)
   THEN RAISE EXCEPTION 'Sales reservation source and policy are immutable' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.sales_order_id IS NULL THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' THEN
   SELECT * INTO witness FROM sales_order_confirmations WHERE company_id=NEW.company_id AND sales_order_id=NEW.sales_order_id;
   SELECT * INTO config FROM sales_reservation_policies WHERE company_id=NEW.company_id AND id=NEW.reservation_policy_id;
   SELECT item INTO old_item FROM jsonb_array_elements(witness.snapshot_json->'reservations') item WHERE item->>'id'=NEW.id::text;
   IF witness.id IS NULL OR witness.confirmation_txid<>txid_current() OR NEW.reservation_txid<>txid_current()
     OR NEW.created_by IS DISTINCT FROM witness.actor_id OR witness.snapshot_json->>'as_of' IS NULL
     OR NEW.status<>'ACTIVE' OR NEW.quantity_consumed_base<>0 OR NEW.version_no<>1 OR NEW.released_at IS NOT NULL OR NEW.released_by IS NOT NULL
     OR old_item IS NULL OR old_item->>'line_id' IS DISTINCT FROM NEW.sales_order_item_id::text
     OR old_item->>'sku_id' IS DISTINCT FROM NEW.sku_id::text OR old_item->>'stock_location_id' IS DISTINCT FROM NEW.stock_location_id::text
     OR (old_item->>'qty_base')::numeric IS DISTINCT FROM NEW.quantity_reserved_base
     OR (old_item->>'expires_at')::timestamptz IS DISTINCT FROM NEW.expires_at
     OR config.id IS NULL OR NOT config.active OR config.timing<>'ON_CONFIRM'
     OR config.effective_from>(witness.snapshot_json->>'as_of')::timestamptz
     OR (config.effective_to IS NOT NULL AND config.effective_to<=(witness.snapshot_json->>'as_of')::timestamptz)
     OR NOT EXISTS(SELECT 1 FROM approval_requests r WHERE r.company_id=config.company_id AND r.id=config.approval_request_id
       AND r.status='APPROVED' AND r.subject_type='sales.reservation_policy' AND r.subject_id=config.id AND r.action_code='sales.reservation_policy.activate')
     OR witness.snapshot_json->'reservation_policy'->>'id' IS DISTINCT FROM config.id::text
     OR (witness.snapshot_json->'reservation_policy'->>'version_no')::integer IS DISTINCT FROM config.version_no
     OR (config.expiry_mode='MANUAL_RELEASE' AND NEW.expires_at IS NOT NULL)
     OR (config.expiry_mode='FIXED_DURATION' AND NEW.expires_at IS DISTINCT FROM (witness.snapshot_json->>'as_of')::timestamptz+make_interval(secs=>config.expiry_seconds))
     OR NOT EXISTS(SELECT 1 FROM sales_orders o JOIN sales_order_items l ON l.company_id=o.company_id AND l.sales_order_id=o.id
       WHERE o.company_id=NEW.company_id AND o.id=NEW.sales_order_id AND l.id=NEW.sales_order_item_id AND (o.status IN('DRAFT','RETURNED') OR (o.status='PENDING_APPROVAL' AND EXISTS(SELECT 1 FROM sales_order_approval_outcomes x WHERE x.company_id=o.company_id AND x.sales_order_id=o.id AND x.resolution='APPROVE' AND x.outcome_txid=txid_current() AND x.order_version_before=o.version_no AND x.actor_id=NEW.created_by AND witness.snapshot_json->>'approval_attempt_id'=x.attempt_id::text)))
       AND o.version_no=witness.order_version_before AND o.fulfillment_type='DELIVERY' AND o.settlement_intent='CASH'
       AND l.sku_id=NEW.sku_id AND l.stock_location_id=NEW.stock_location_id AND l.qty_base=NEW.quantity_reserved_base)
   THEN RAISE EXCEPTION 'Sales reservation requires canonical confirmation witness, line and policy' USING ERRCODE='23514'; END IF;
 ELSE
   SELECT * INTO cancelled FROM sales_order_cancellations WHERE company_id=NEW.company_id AND sales_order_id=NEW.sales_order_id;
   IF OLD.status NOT IN('ACTIVE','PARTIAL') OR NEW.status<>'CANCELLED' OR OLD.quantity_consumed_base<>0 OR NEW.quantity_consumed_base<>OLD.quantity_consumed_base
     OR cancelled.id IS NULL OR cancelled.cancellation_txid<>txid_current() OR NEW.released_by IS DISTINCT FROM cancelled.actor_id
     OR NEW.released_at IS DISTINCT FROM cancelled.cancelled_at
     OR NOT (cancelled.result_json->'released_reservation_ids' ? NEW.id::text)
   THEN RAISE EXCEPTION 'Sales reservation release requires same-transaction cancellation witness' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION check_sales_reservation_committed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.sales_order_id IS NOT NULL AND (NEW.reservation_txid<>txid_current() OR NOT EXISTS(
   SELECT 1 FROM sales_orders o WHERE o.company_id=NEW.company_id AND o.id=NEW.sales_order_id AND (o.status='CONFIRMED' OR (o.status='APPROVED' AND EXISTS(SELECT 1 FROM sales_order_approval_outcomes x WHERE x.company_id=o.company_id AND x.sales_order_id=o.id AND x.resolution='APPROVE' AND x.outcome_txid=txid_current() AND x.order_version_after=o.version_no)))))
 THEN RAISE EXCEPTION 'Sales reservation must commit with confirmed order' USING ERRCODE='23514'; END IF;
 IF NEW.sales_order_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM stock_balances b
   WHERE b.company_id=NEW.company_id AND b.sku_id=NEW.sku_id AND b.stock_location_id=NEW.stock_location_id
     AND b.qty_balance=(SELECT coalesce(sum(qty_delta_base),0) FROM inventory_ledger WHERE company_id=b.company_id AND sku_id=b.sku_id AND stock_location_id=b.stock_location_id)
     AND b.reserved_qty=(SELECT coalesce(sum(quantity_reserved_base-quantity_consumed_base),0) FROM stock_reservations WHERE company_id=b.company_id AND sku_id=b.sku_id AND stock_location_id=b.stock_location_id AND status IN('ACTIVE','PARTIAL')))
 THEN RAISE EXCEPTION 'Sales reservation cache must reconcile at commit' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION check_sales_confirmation_committed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.confirmation_txid<>txid_current() OR NOT EXISTS(
    SELECT 1 FROM sales_orders o WHERE o.company_id=NEW.company_id AND o.id=NEW.sales_order_id
    AND (o.status='CONFIRMED' OR (o.status='APPROVED' AND EXISTS(SELECT 1 FROM sales_order_approval_outcomes x WHERE x.company_id=o.company_id AND x.sales_order_id=o.id AND x.resolution='APPROVE' AND x.outcome_txid=txid_current() AND x.order_version_after=o.version_no AND NEW.snapshot_json->>'approval_attempt_id'=x.attempt_id::text))) AND o.version_no=NEW.order_version_after
    AND NEW.result_json->>'id'=o.id::text AND NEW.result_json->>'status'=o.status
    AND (NEW.result_json->>'version_no')::integer=o.version_no
  ) THEN RAISE EXCEPTION 'confirmation receipt must commit with confirmed header' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
