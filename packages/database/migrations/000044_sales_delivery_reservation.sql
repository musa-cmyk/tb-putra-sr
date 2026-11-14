-- L025-RSV-01: parent Sales alternatif, constraint/histori transfer dipertahankan.
CREATE TABLE sales_order_cancellations (
 id uuid PRIMARY KEY, company_id uuid NOT NULL, sales_order_id uuid NOT NULL,
 order_version_before integer NOT NULL CHECK(order_version_before>0),
 order_version_after integer NOT NULL CHECK(order_version_after=order_version_before+1),
 actor_id uuid NOT NULL, actor_session_id uuid NOT NULL, reason_code_id uuid NOT NULL, cancelled_at timestamptz NOT NULL,
 snapshot_json jsonb NOT NULL CHECK(jsonb_typeof(snapshot_json)='object'), snapshot_hash varchar(64) NOT NULL CHECK(snapshot_hash ~ '^[a-f0-9]{64}$'),
 result_json jsonb NOT NULL CHECK(jsonb_typeof(result_json)='object'), cancellation_txid bigint NOT NULL DEFAULT txid_current(),
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,id), UNIQUE(company_id,sales_order_id),
 FOREIGN KEY(company_id,sales_order_id) REFERENCES sales_orders(company_id,id),
 FOREIGN KEY(company_id,actor_id) REFERENCES users(company_id,id),
 FOREIGN KEY(company_id,actor_session_id) REFERENCES user_sessions(company_id,id),
 FOREIGN KEY(company_id,reason_code_id) REFERENCES reason_codes(company_id,id)
);
CREATE TRIGGER sales_cancellation_immutable BEFORE UPDATE OR DELETE ON sales_order_cancellations
FOR EACH ROW EXECUTE FUNCTION guard_sales_confirmation_history();

ALTER TABLE stock_reservations ALTER COLUMN stock_transfer_id DROP NOT NULL;
ALTER TABLE stock_reservations ALTER COLUMN stock_transfer_item_id DROP NOT NULL;
ALTER TABLE stock_reservations ADD COLUMN sales_order_id uuid, ADD COLUMN sales_order_item_id uuid,
 ADD COLUMN reservation_policy_id uuid, ADD COLUMN expires_at timestamptz, ADD COLUMN reservation_txid bigint;
ALTER TABLE stock_reservations ADD COLUMN source_type varchar(32) GENERATED ALWAYS AS
 (CASE WHEN sales_order_id IS NOT NULL THEN 'SALES_ORDER'::varchar ELSE 'STOCK_TRANSFER'::varchar END) STORED,
 ADD COLUMN source_id uuid GENERATED ALWAYS AS (coalesce(sales_order_id,stock_transfer_id)) STORED,
 ADD COLUMN source_line_id uuid GENERATED ALWAYS AS (coalesce(sales_order_item_id,stock_transfer_item_id)) STORED;
ALTER TABLE stock_reservations ADD CONSTRAINT stock_reservations_source_pair_ck CHECK(
 (stock_transfer_id IS NOT NULL AND stock_transfer_item_id IS NOT NULL AND sales_order_id IS NULL AND sales_order_item_id IS NULL
  AND reservation_policy_id IS NULL AND expires_at IS NULL AND reservation_txid IS NULL AND status IN('ACTIVE','PARTIAL','CONSUMED','RELEASED','CANCELLED'))
 OR (stock_transfer_id IS NULL AND stock_transfer_item_id IS NULL AND sales_order_id IS NOT NULL AND sales_order_item_id IS NOT NULL
  AND reservation_policy_id IS NOT NULL AND reservation_txid IS NOT NULL));
ALTER TABLE stock_reservations ADD CONSTRAINT stock_reservations_sales_order_fk FOREIGN KEY(company_id,sales_order_id) REFERENCES sales_orders(company_id,id),
 ADD CONSTRAINT stock_reservations_sales_item_fk FOREIGN KEY(company_id,sales_order_item_id) REFERENCES sales_order_items(company_id,id),
 ADD CONSTRAINT stock_reservations_sales_policy_fk FOREIGN KEY(company_id,reservation_policy_id) REFERENCES sales_reservation_policies(company_id,id);
ALTER TABLE stock_reservations DROP CONSTRAINT stock_reservations_status_check;
ALTER TABLE stock_reservations ADD CONSTRAINT stock_reservations_status_check CHECK(status IN('ACTIVE','PARTIAL','CONSUMED','RELEASED','EXPIRED','CANCELLED'));
CREATE UNIQUE INDEX stock_reservations_source_active_uq ON stock_reservations(company_id,source_type,source_line_id,stock_location_id) WHERE status IN('ACTIVE','PARTIAL');
CREATE INDEX stock_reservations_source_idx ON stock_reservations(company_id,source_type,source_id);
CREATE INDEX stock_reservations_expiry_idx ON stock_reservations(company_id,expires_at) WHERE sales_order_id IS NOT NULL AND status IN('ACTIVE','PARTIAL');

CREATE FUNCTION guard_sales_reservation_source() RETURNS trigger LANGUAGE plpgsql AS $$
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
       WHERE o.company_id=NEW.company_id AND o.id=NEW.sales_order_id AND l.id=NEW.sales_order_item_id AND o.status IN('DRAFT','RETURNED')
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
CREATE TRIGGER stock_reservations_sales_source_guard BEFORE INSERT OR UPDATE ON stock_reservations FOR EACH ROW EXECUTE FUNCTION guard_sales_reservation_source();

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
        OR NEW.customer_id IS NOT NULL OR NEW.fulfillment_type NOT IN('PICKUP','DELIVERY') OR NEW.payment_status<>'NOT_STARTED'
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


CREATE FUNCTION check_sales_cancellation_committed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.cancellation_txid<>txid_current() OR NOT EXISTS(SELECT 1 FROM sales_orders o WHERE o.company_id=NEW.company_id AND o.id=NEW.sales_order_id
   AND o.status='CANCELLED' AND o.version_no=NEW.order_version_after AND o.cancel_reason_code_id=NEW.reason_code_id
   AND NEW.result_json->>'id'=o.id::text AND NEW.result_json->>'status'=o.status AND (NEW.result_json->>'version_no')::integer=o.version_no)
 THEN RAISE EXCEPTION 'Cancellation receipt must commit with cancelled header' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM stock_reservations r JOIN stock_balances b ON b.company_id=r.company_id AND b.sku_id=r.sku_id AND b.stock_location_id=r.stock_location_id
   WHERE r.company_id=NEW.company_id AND r.sales_order_id=NEW.sales_order_id
   AND (b.qty_balance<>(SELECT coalesce(sum(qty_delta_base),0) FROM inventory_ledger WHERE company_id=b.company_id AND sku_id=b.sku_id AND stock_location_id=b.stock_location_id)
    OR b.reserved_qty<>(SELECT coalesce(sum(quantity_reserved_base-quantity_consumed_base),0) FROM stock_reservations WHERE company_id=b.company_id AND sku_id=b.sku_id AND stock_location_id=b.stock_location_id AND status IN('ACTIVE','PARTIAL'))))
 THEN RAISE EXCEPTION 'Sales cancellation cache must reconcile at commit' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER sales_cancellation_commit_check AFTER INSERT ON sales_order_cancellations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_sales_cancellation_committed();
CREATE FUNCTION check_sales_reservation_committed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.sales_order_id IS NOT NULL AND (NEW.reservation_txid<>txid_current() OR NOT EXISTS(
   SELECT 1 FROM sales_orders o WHERE o.company_id=NEW.company_id AND o.id=NEW.sales_order_id AND o.status='CONFIRMED'))
 THEN RAISE EXCEPTION 'Sales reservation must commit with confirmed order' USING ERRCODE='23514'; END IF;
 IF NEW.sales_order_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM stock_balances b
   WHERE b.company_id=NEW.company_id AND b.sku_id=NEW.sku_id AND b.stock_location_id=NEW.stock_location_id
     AND b.qty_balance=(SELECT coalesce(sum(qty_delta_base),0) FROM inventory_ledger WHERE company_id=b.company_id AND sku_id=b.sku_id AND stock_location_id=b.stock_location_id)
     AND b.reserved_qty=(SELECT coalesce(sum(quantity_reserved_base-quantity_consumed_base),0) FROM stock_reservations WHERE company_id=b.company_id AND sku_id=b.sku_id AND stock_location_id=b.stock_location_id AND status IN('ACTIVE','PARTIAL')))
 THEN RAISE EXCEPTION 'Sales reservation cache must reconcile at commit' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER sales_reservation_commit_check AFTER INSERT ON stock_reservations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_sales_reservation_committed();
