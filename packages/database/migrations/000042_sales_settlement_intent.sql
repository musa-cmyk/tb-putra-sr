-- L025-CRD-01: pilihan tersimpan, tanpa default/backfill/aktivasi kredit.
ALTER TABLE sales_orders ADD COLUMN settlement_intent varchar(8);
ALTER TABLE sales_orders ADD CONSTRAINT sales_orders_settlement_intent_ck CHECK(settlement_intent IS NULL OR settlement_intent IN('CASH','CREDIT'));

CREATE OR REPLACE FUNCTION guard_sales_demo_confirm_header() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE witness sales_order_confirmations%ROWTYPE; marker jsonb; manual jsonb;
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
        OR NEW.customer_id IS NOT NULL OR NEW.fulfillment_type<>'PICKUP' OR NEW.payment_status<>'NOT_STARTED'
        OR NEW.fee_total<>0
        OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by']) IS DISTINCT FROM
           (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by']) THEN
        RAISE EXCEPTION 'demo confirm witness or unchanged business fields required' USING ERRCODE='23514';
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
    IF OLD.status NOT IN ('DRAFT','RETURNED') OR NEW.status<>OLD.status
      OR NEW.id<>OLD.id OR NEW.company_id<>OLD.company_id OR NEW.branch_id<>OLD.branch_id
      OR NEW.document_no<>OLD.document_no OR NEW.created_by<>OLD.created_by OR NEW.created_at<>OLD.created_at THEN
      RAISE EXCEPTION 'sales writer is unavailable or immutable identity changed' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
