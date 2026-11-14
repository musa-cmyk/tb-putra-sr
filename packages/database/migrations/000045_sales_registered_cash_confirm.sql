-- PRD-SAL-003/004, CMD-02: CASH customer canonical. Tanpa AR, config/grant/seed usaha.
-- Migration40..44 dan receipt historis tetap immutable.
CREATE OR REPLACE FUNCTION guard_sales_demo_confirm_header() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE witness sales_order_confirmations%ROWTYPE; marker jsonb; manual jsonb; cancelled sales_order_cancellations%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'sales history is preserved' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' AND NEW.status<>'DRAFT' THEN RAISE EXCEPTION 'sales writer is unavailable' USING ERRCODE='23514'; END IF;
  IF NEW.posted_at IS NOT NULL OR NEW.posted_by IS NOT NULL THEN
    RAISE EXCEPTION 'sales posting is unavailable' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' THEN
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
    IF OLD.status IN('DRAFT','CONFIRMED') AND NEW.status='CANCELLED' THEN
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
