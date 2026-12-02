-- DLV-02 ongkir (Owner decision OPERATIONS_POLICY_OWNER_DECISION_2026-11-26 DLV-02; workflow 03-E §21;
-- BR-09.10): the delivery fee is fixed on the sale (default Rp0, entered by hand), is part of the
-- invoice (grand_total = subtotal - discount + tax + fee + rounding, already enforced by
-- 000031/000035) and is never charged on a PICKUP sale.
-- Re-creates guard_sales_demo_confirm_header from 000082 with one change: the confirm and post
-- paths accept a non-zero fee_total only for DELIVERY (was: always zero). Everything else is
-- copied unchanged. Adds a table check so no write path can put a fee on a pickup sale.

ALTER TABLE sales_orders ADD CONSTRAINT sales_orders_fee_delivery_only
  CHECK (fee_total=0 OR fulfillment_type='DELIVERY');

CREATE OR REPLACE FUNCTION guard_sales_demo_confirm_header()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE witness sales_order_confirmations%ROWTYPE; manual jsonb; cancelled sales_order_cancellations%ROWTYPE; attempt sales_order_approval_attempts%ROWTYPE; outcome sales_order_approval_outcomes%ROWTYPE; posting sales_order_postings%ROWTYPE; voided sales_order_voids%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'sales history is preserved' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' AND NEW.status<>'DRAFT' THEN RAISE EXCEPTION 'sales writer is unavailable' USING ERRCODE='23514'; END IF;
  -- SIP-A (CMD-03/SAL-07): CONFIRMED/APPROVED pickup -> POSTED only with an atomic posting witness.
  IF TG_OP='UPDATE' AND OLD.status IN ('CONFIRMED','APPROVED') AND NEW.status='POSTED' THEN
    SELECT * INTO posting FROM sales_order_postings WHERE company_id=NEW.company_id AND sales_order_id=NEW.id;
    IF NOT sales_runtime_permitted(NEW.company_id)
      OR posting.id IS NULL OR posting.posting_txid<>txid_current()
      OR posting.order_version_before<>OLD.version_no OR posting.order_version_after<>NEW.version_no
      OR NEW.updated_by IS DISTINCT FROM posting.actor_id OR NEW.posted_by IS DISTINCT FROM posting.actor_id
      OR NEW.posted_at IS DISTINCT FROM posting.posted_at
      OR NEW.fulfillment_type NOT IN ('PICKUP','DELIVERY') OR coalesce(NEW.settlement_intent,'') NOT IN ('CASH','CREDIT')
      OR (NEW.settlement_intent='CREDIT' AND NOT EXISTS(SELECT 1 FROM sales_credit_postings k
        WHERE k.company_id=NEW.company_id AND k.sales_order_id=NEW.id AND k.sales_invoice_id=posting.sales_invoice_id
          AND k.posting_txid=txid_current() AND k.posted_at=posting.posted_at))
      OR NEW.customer_id IS NULL OR NEW.payment_status<>'NOT_STARTED' OR (NEW.fee_total<>0 AND NEW.fulfillment_type<>'DELIVERY')
      -- Pickup issues stock now and holds no reservation; delivery (DLV-02a, BR-09.03/09.04) keeps
      -- every line's full, unconsumed reservation and issues nothing until dispatch.
      OR (NEW.fulfillment_type='PICKUP' AND (posting.inventory_posting_id IS NULL
        OR EXISTS(SELECT 1 FROM stock_reservations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id AND status IN('ACTIVE','PARTIAL'))))
      OR (NEW.fulfillment_type='DELIVERY' AND (posting.inventory_posting_id IS NOT NULL
        OR EXISTS(SELECT 1 FROM stock_reservations r WHERE r.company_id=NEW.company_id AND r.sales_order_id=NEW.id
          AND (r.status<>'ACTIVE' OR r.quantity_consumed_base<>0))
        OR EXISTS(SELECT 1 FROM sales_order_items i WHERE i.company_id=NEW.company_id AND i.sales_order_id=NEW.id
          AND (SELECT count(*) FROM stock_reservations r WHERE r.company_id=i.company_id AND r.sales_order_id=NEW.id
            AND r.sales_order_item_id=i.id AND r.status='ACTIVE' AND r.sku_id=i.sku_id
            AND r.stock_location_id=i.stock_location_id AND r.quantity_reserved_base=i.qty_base)<>1)))
      OR NOT ((OLD.status='CONFIRMED' AND EXISTS(SELECT 1 FROM sales_order_confirmations c WHERE c.company_id=NEW.company_id AND c.sales_order_id=NEW.id AND c.order_version_after=OLD.version_no))
           OR (OLD.status='APPROVED' AND EXISTS(SELECT 1 FROM sales_order_approval_outcomes x WHERE x.company_id=NEW.company_id AND x.sales_order_id=NEW.id AND x.resolution='APPROVE' AND x.order_version_after=OLD.version_no)))
      OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by','posted_at','posted_by']) IS DISTINCT FROM
         (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by','posted_at','posted_by'])
    THEN RAISE EXCEPTION 'Sales posting requires an atomic posting witness and unchanged business fields' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  -- VOID-01 (SAL-09): POSTED -> VOID only with this transaction's posted void witness; only the
  -- status, version and cancellation stamp change.
  IF TG_OP='UPDATE' AND OLD.status='POSTED' AND NEW.status='VOID' THEN
    SELECT * INTO voided FROM sales_order_voids WHERE company_id=NEW.company_id AND sales_order_id=NEW.id AND status='POSTED';
    IF voided.id IS NULL OR voided.void_txid<>txid_current()
      OR voided.order_version_before<>OLD.version_no OR voided.order_version_after<>NEW.version_no
      OR NEW.updated_by IS DISTINCT FROM voided.posted_by OR NEW.cancelled_by IS DISTINCT FROM voided.posted_by
      OR NEW.cancelled_at IS DISTINCT FROM voided.posted_at OR NEW.cancel_reason_code_id IS DISTINCT FROM voided.reason_code_id
      OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by','cancelled_at','cancelled_by','cancel_reason_code_id']) IS DISTINCT FROM
         (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by','cancelled_at','cancelled_by','cancel_reason_code_id'])
    THEN RAISE EXCEPTION 'Sales void requires its posted void witness and unchanged business fields' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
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
        SELECT * INTO witness FROM sales_order_confirmations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id;
      IF NOT sales_runtime_permitted(NEW.company_id)
        OR witness.id IS NULL OR witness.confirmation_txid<>txid_current()
        OR witness.order_version_before<>OLD.version_no OR witness.order_version_after<>NEW.version_no
        OR witness.actor_id IS DISTINCT FROM NEW.updated_by
        OR coalesce(NEW.settlement_intent,'') NOT IN ('CASH','CREDIT')
        OR (NEW.settlement_intent='CREDIT' AND (NEW.customer_id IS NULL
          OR NOT EXISTS(SELECT 1 FROM customer_credit_profiles k WHERE k.company_id=NEW.company_id
            AND k.customer_id=NEW.customer_id AND k.credit_status='ACTIVE' AND k.payment_term_days>0 AND k.credit_limit>0
            AND witness.snapshot_json->'credit'->>'profile_id'=k.id::text
            AND (witness.snapshot_json->'credit'->>'version_no')::integer=k.version_no)))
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
        OR (NEW.fee_total<>0 AND NEW.fulfillment_type<>'DELIVERY')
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
        SELECT * INTO cancelled FROM sales_order_cancellations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id;
      IF NOT sales_runtime_permitted(NEW.company_id) OR cancelled.id IS NULL OR cancelled.cancellation_txid<>txid_current()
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
END $function$;
