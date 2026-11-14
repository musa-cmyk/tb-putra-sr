-- LOCAL025-P1: catalog saja, tanpa grant. Command tetap hanya runtime demo terverifikasi.
INSERT INTO permissions(id,code,module,action,description,sensitive)
VALUES('ea7e4e85-8ec7-4aba-8173-c395d6d11040','sales.order.confirm','sales.order','confirm','Konfirmasi Sales dengan validasi ulang',true)
ON CONFLICT(code) DO NOTHING;

CREATE TABLE sales_order_confirmations (
  id uuid PRIMARY KEY, company_id uuid NOT NULL, sales_order_id uuid NOT NULL,
  order_version_before integer NOT NULL CHECK(order_version_before>0),
  order_version_after integer NOT NULL CHECK(order_version_after=order_version_before+1),
  actor_id uuid NOT NULL, actor_session_id uuid NOT NULL,
  snapshot_json jsonb NOT NULL CHECK(jsonb_typeof(snapshot_json)='object'),
  snapshot_hash varchar(64) NOT NULL CHECK(snapshot_hash ~ '^[0-9a-f]{64}$'),
  result_json jsonb NOT NULL CHECK(jsonb_typeof(result_json)='object'),
  confirmation_txid bigint NOT NULL DEFAULT txid_current(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,id), UNIQUE(company_id,sales_order_id),
  FOREIGN KEY(company_id,sales_order_id) REFERENCES sales_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,actor_id) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,actor_session_id) REFERENCES user_sessions(company_id,id) ON DELETE RESTRICT
);
CREATE FUNCTION guard_sales_confirmation_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'sales confirmation is immutable' USING ERRCODE='23514';
END $$;
CREATE TRIGGER sales_confirmation_immutable BEFORE UPDATE OR DELETE ON sales_order_confirmations
FOR EACH ROW EXECUTE FUNCTION guard_sales_confirmation_history();

-- Ganti hanya trigger header; guard item/adjustment migration 31 dipertahankan.
CREATE FUNCTION guard_sales_demo_confirm_header() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE witness sales_order_confirmations%ROWTYPE; marker jsonb;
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
        OR NEW.customer_id IS NOT NULL OR NEW.fulfillment_type<>'PICKUP' OR NEW.payment_status<>'NOT_STARTED'
        OR NEW.discount_total<>0 OR NEW.fee_total<>0
        OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by']) IS DISTINCT FROM
           (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by']) THEN
        RAISE EXCEPTION 'demo confirm witness or unchanged business fields required' USING ERRCODE='23514';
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
DROP TRIGGER sales_orders_read_foundation_guard ON sales_orders;
CREATE TRIGGER sales_orders_demo_confirm_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_orders
FOR EACH ROW EXECUTE FUNCTION guard_sales_demo_confirm_header();

CREATE FUNCTION check_sales_confirmation_committed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.confirmation_txid<>txid_current() OR NOT EXISTS(
    SELECT 1 FROM sales_orders o WHERE o.company_id=NEW.company_id AND o.id=NEW.sales_order_id
    AND o.status='CONFIRMED' AND o.version_no=NEW.order_version_after
    AND NEW.result_json->>'id'=o.id::text AND NEW.result_json->>'status'=o.status
    AND (NEW.result_json->>'version_no')::integer=o.version_no
  ) THEN RAISE EXCEPTION 'confirmation receipt must commit with confirmed header' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER sales_confirmation_commit_check AFTER INSERT ON sales_order_confirmations
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_sales_confirmation_committed();
