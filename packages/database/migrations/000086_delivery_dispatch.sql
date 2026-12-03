-- DLV-05/06/07: assign driver, mark READY, dispatch (Lock API DLV-05/06/07; workflow 03-E steps
-- 04-06, state READY -> OUT_FOR_DELIVERY; BR-09.03/09.04: stock leaves the warehouse only at
-- dispatch). Dispatch moves the delivery quantities from the source warehouse location to the
-- company IN_TRANSIT location as exact zero-sum pairs (DELIVERY_DISPATCH), consumes the sale's
-- reservation for those quantities, and opens delivery attempt 1. Completion (POD), failure and
-- return-to-warehouse are later slices. Additive (NEXT-02): catalog permissions without grants,
-- one posting type, witness tables, and re-created writer guards that only add transitions.

INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000934','delivery.assign','delivery','assign','Tugaskan sopir surat jalan',false),
('5a1e0000-0000-4000-8000-000000000935','delivery.prepare','delivery','prepare','Tandai surat jalan siap dimuat',false),
('5a1e0000-0000-4000-8000-000000000936','delivery.dispatch','delivery','dispatch','Berangkatkan surat jalan (stok keluar ke perjalanan)',false)
ON CONFLICT(code) DO NOTHING;

ALTER TABLE inventory_postings DROP CONSTRAINT inventory_postings_posting_type_ck;
ALTER TABLE inventory_postings ADD CONSTRAINT inventory_postings_posting_type_ck CHECK (
  posting_type IN (
    'OPENING_BALANCE','STOCK_ADJUSTMENT','STOCK_OPNAME','TRANSFER_DISPATCH',
    'TRANSFER_RECEIPT','TRANSFER_DISCREPANCY','PURCHASE_RECEIPT','PURCHASE_RETURN',
    'SALE_ISSUE','SALES_RETURN','WRITE_OFF','REVERSAL','DELIVERY_DISPATCH'
  )
);

-- READY witness (one per transition; history kept).
CREATE TABLE delivery_order_ready_marks (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  delivery_order_id uuid NOT NULL,
  order_version_before integer NOT NULL CHECK(order_version_before>0),
  order_version_after integer NOT NULL CHECK(order_version_after=order_version_before+1),
  actor_id uuid NOT NULL,
  ready_at timestamptz NOT NULL,
  ready_txid bigint NOT NULL DEFAULT txid_current(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,id), UNIQUE(company_id,delivery_order_id,order_version_before),
  FOREIGN KEY(company_id,delivery_order_id) REFERENCES delivery_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,actor_id) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE TRIGGER delivery_order_ready_marks_immutable BEFORE UPDATE OR DELETE ON delivery_order_ready_marks
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER delivery_order_ready_marks_no_truncate BEFORE TRUNCATE ON delivery_order_ready_marks
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- Dispatch witness: one per delivery order (the whole surat jalan leaves at once).
CREATE TABLE delivery_order_dispatches (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  delivery_order_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  inventory_posting_id uuid NOT NULL,
  order_version_before integer NOT NULL CHECK(order_version_before>0),
  order_version_after integer NOT NULL CHECK(order_version_after=order_version_before+1),
  actor_id uuid NOT NULL,
  dispatched_at timestamptz NOT NULL,
  dispatch_txid bigint NOT NULL DEFAULT txid_current(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,id), UNIQUE(company_id,delivery_order_id), UNIQUE(company_id,attempt_id),
  FOREIGN KEY(company_id,delivery_order_id) REFERENCES delivery_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,assignment_id) REFERENCES delivery_assignments(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,inventory_posting_id) REFERENCES inventory_postings(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,actor_id) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE TABLE delivery_order_dispatch_items (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  delivery_order_dispatch_id uuid NOT NULL,
  delivery_order_item_id uuid NOT NULL,
  stock_reservation_id uuid NOT NULL,
  quantity_base numeric(19,4) NOT NULL CHECK(quantity_base>0),
  source_ledger_id uuid NOT NULL,
  transit_ledger_id uuid NOT NULL,
  dispatch_txid bigint NOT NULL DEFAULT txid_current(),
  UNIQUE(company_id,id), UNIQUE(company_id,delivery_order_item_id),
  FOREIGN KEY(company_id,delivery_order_dispatch_id) REFERENCES delivery_order_dispatches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,delivery_order_item_id) REFERENCES delivery_order_items(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,stock_reservation_id) REFERENCES stock_reservations(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX delivery_order_dispatch_items_reservation_idx
  ON delivery_order_dispatch_items(company_id,stock_reservation_id,dispatch_txid);
CREATE TRIGGER delivery_order_dispatches_immutable BEFORE UPDATE OR DELETE ON delivery_order_dispatches
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER delivery_order_dispatches_no_truncate BEFORE TRUNCATE ON delivery_order_dispatches
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER delivery_order_dispatch_items_immutable BEFORE UPDATE OR DELETE ON delivery_order_dispatch_items
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER delivery_order_dispatch_items_no_truncate BEFORE TRUNCATE ON delivery_order_dispatch_items
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- Assignment: one active driver per delivery order while it has not left (WAITING/PREPARING/READY);
-- a reassignment closes the previous row (only unassigned_at changes). History is kept.
CREATE FUNCTION guard_delivery_assignment_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d delivery_orders%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'delivery assignment history is preserved' USING ERRCODE='23514'; END IF;
  SELECT * INTO d FROM delivery_orders WHERE company_id=NEW.company_id AND id=NEW.delivery_order_id;
  IF d.id IS NULL OR d.status NOT IN('WAITING','PREPARING','READY') THEN
    RAISE EXCEPTION 'A driver is assigned only before the delivery leaves' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.unassigned_at IS NOT NULL OR NOT EXISTS(SELECT 1 FROM employees e WHERE e.company_id=NEW.company_id
      AND e.id=NEW.driver_employee_id AND e.active AND e.deleted_at IS NULL AND (e.branch_id IS NULL OR e.branch_id=d.branch_id))
    THEN RAISE EXCEPTION 'Driver must be an active employee of the delivery branch' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.unassigned_at IS NOT NULL OR NEW.unassigned_at IS NULL
    OR (to_jsonb(NEW)-'unassigned_at') IS DISTINCT FROM (to_jsonb(OLD)-'unassigned_at')
  THEN RAISE EXCEPTION 'Only an active assignment may be closed' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER delivery_assignments_writer_guard BEFORE INSERT OR UPDATE OR DELETE ON delivery_assignments
  FOR EACH ROW EXECUTE FUNCTION guard_delivery_assignment_write();
CREATE TRIGGER delivery_assignments_no_truncate BEFORE TRUNCATE ON delivery_assignments
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- Attempt 1 is opened only by the same-transaction dispatch; outcomes belong to later slices.
CREATE FUNCTION guard_delivery_attempt_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'delivery attempts change only through later delivery commands' USING ERRCODE='23514'; END IF;
  IF NEW.attempt_no<>1 OR NEW.outcome<>'IN_PROGRESS' OR NEW.dispatch_at IS NULL
    OR NEW.arrived_at IS NOT NULL OR NEW.completed_at IS NOT NULL OR NEW.failure_reason_code_id IS NOT NULL
    OR NEW.return_received_at IS NOT NULL
    OR NOT EXISTS(SELECT 1 FROM delivery_order_dispatches w WHERE w.company_id=NEW.company_id
      AND w.delivery_order_id=NEW.delivery_order_id AND w.attempt_id=NEW.id AND w.dispatch_txid=txid_current()
      AND w.dispatched_at=NEW.dispatch_at)
  THEN RAISE EXCEPTION 'Delivery attempt requires its same-transaction dispatch' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER delivery_attempts_writer_guard BEFORE INSERT OR UPDATE OR DELETE ON delivery_attempts
  FOR EACH ROW EXECUTE FUNCTION guard_delivery_attempt_write();
CREATE TRIGGER delivery_attempts_no_truncate BEFORE TRUNCATE ON delivery_attempts
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- Header guard (re-created from 000083, adding two transitions with their witnesses).
CREATE OR REPLACE FUNCTION guard_delivery_order_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c delivery_order_cancellations%ROWTYPE; r delivery_order_ready_marks%ROWTYPE;
  w delivery_order_dispatches%ROWTYPE;
  fixed text[] := ARRAY['status','version_no','updated_at','updated_by'];
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'delivery history is preserved' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'WAITING' OR NEW.version_no<>1 OR NEW.posted_at IS NOT NULL OR NEW.posted_by IS NOT NULL
      OR NEW.cancelled_at IS NOT NULL OR NEW.cancelled_by IS NOT NULL OR NEW.cancel_reason_code_id IS NOT NULL
      OR NEW.cod_amount<>0 OR NEW.delivery_fee<0 OR NEW.updated_by IS DISTINCT FROM NEW.created_by
    THEN RAISE EXCEPTION 'A delivery order starts WAITING without dispatch, cancellation or COD' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status='WAITING' AND NEW.status='CANCELLED' THEN
    SELECT * INTO c FROM delivery_order_cancellations WHERE company_id=NEW.company_id AND delivery_order_id=NEW.id;
    IF c.id IS NULL OR c.cancellation_txid<>txid_current()
      OR c.order_version_before<>OLD.version_no OR c.order_version_after<>NEW.version_no
      OR NEW.cancelled_by IS DISTINCT FROM c.actor_id OR NEW.updated_by IS DISTINCT FROM c.actor_id
      OR NEW.cancelled_at IS DISTINCT FROM c.cancelled_at OR NEW.cancel_reason_code_id IS DISTINCT FROM c.reason_code_id
      OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by','cancelled_at','cancelled_by','cancel_reason_code_id'])
         IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by','cancelled_at','cancelled_by','cancel_reason_code_id'])
    THEN RAISE EXCEPTION 'Delivery cancellation requires its same-transaction witness and unchanged fields' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN('WAITING','PREPARING') AND NEW.status='READY' THEN
    SELECT * INTO r FROM delivery_order_ready_marks WHERE company_id=NEW.company_id AND delivery_order_id=NEW.id
      AND order_version_before=OLD.version_no;
    IF r.id IS NULL OR r.ready_txid<>txid_current() OR r.order_version_after<>NEW.version_no
      OR NEW.updated_by IS DISTINCT FROM r.actor_id
      OR (to_jsonb(NEW)-fixed) IS DISTINCT FROM (to_jsonb(OLD)-fixed)
    THEN RAISE EXCEPTION 'Delivery READY requires its same-transaction witness and unchanged fields' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status='READY' AND NEW.status='OUT_FOR_DELIVERY' THEN
    SELECT * INTO w FROM delivery_order_dispatches WHERE company_id=NEW.company_id AND delivery_order_id=NEW.id;
    IF w.id IS NULL OR w.dispatch_txid<>txid_current()
      OR w.order_version_before<>OLD.version_no OR w.order_version_after<>NEW.version_no
      OR NEW.updated_by IS DISTINCT FROM w.actor_id
      OR (to_jsonb(NEW)-fixed) IS DISTINCT FROM (to_jsonb(OLD)-fixed)
    THEN RAISE EXCEPTION 'Delivery dispatch requires its same-transaction witness and unchanged fields' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'delivery writer is unavailable for this transition' USING ERRCODE='23514';
END $$;

-- Lines (re-created from 000083): inserted with their WAITING order; at dispatch only
-- dispatched_qty_base moves from 0 to the planned quantity, matching the dispatch line.
CREATE OR REPLACE FUNCTION guard_delivery_order_item_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'delivery lines are changed only by later delivery commands' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.dispatched_qty_base<>0 OR NEW.dispatched_qty_base<>OLD.planned_qty_base
      OR (to_jsonb(NEW)-'dispatched_qty_base') IS DISTINCT FROM (to_jsonb(OLD)-'dispatched_qty_base')
      OR NOT EXISTS(SELECT 1 FROM delivery_order_dispatch_items i WHERE i.company_id=NEW.company_id
        AND i.delivery_order_item_id=NEW.id AND i.dispatch_txid=txid_current() AND i.quantity_base=NEW.dispatched_qty_base)
    THEN RAISE EXCEPTION 'delivery lines are changed only by later delivery commands' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.planned_qty_base<=0 OR NEW.dispatched_qty_base<>0 OR NEW.delivered_qty_base<>0 OR NEW.returned_qty_base<>0
    OR NOT EXISTS(SELECT 1 FROM delivery_order_creations w JOIN delivery_orders d
      ON d.company_id=w.company_id AND d.id=w.delivery_order_id
      WHERE w.company_id=NEW.company_id AND w.delivery_order_id=NEW.delivery_order_id
        AND w.creation_txid=txid_current() AND d.status='WAITING' AND d.version_no=1)
  THEN RAISE EXCEPTION 'Delivery line requires its WAITING order created in this transaction' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

-- Commit check: a dispatch is complete only with an active assignment, one dispatch line per
-- delivery line at its planned quantity, a DELIVERY_DISPATCH posting that moves exactly those
-- quantities, and attempt 1.
CREATE FUNCTION check_delivery_order_dispatched() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d delivery_orders%ROWTYPE;
BEGIN
  SELECT * INTO d FROM delivery_orders WHERE company_id=NEW.company_id AND id=NEW.delivery_order_id;
  IF d.status<>'OUT_FOR_DELIVERY'
    OR NOT EXISTS(SELECT 1 FROM delivery_assignments a WHERE a.company_id=NEW.company_id AND a.id=NEW.assignment_id
      AND a.delivery_order_id=NEW.delivery_order_id AND a.unassigned_at IS NULL)
    OR NOT EXISTS(SELECT 1 FROM delivery_attempts t WHERE t.company_id=NEW.company_id AND t.id=NEW.attempt_id
      AND t.delivery_order_id=NEW.delivery_order_id AND t.attempt_no=1)
    OR NOT EXISTS(SELECT 1 FROM inventory_postings p WHERE p.company_id=NEW.company_id AND p.id=NEW.inventory_posting_id
      AND p.posting_type='DELIVERY_DISPATCH' AND p.reference_type='DELIVERY_DISPATCH' AND p.reference_id=NEW.id)
    OR EXISTS(SELECT 1 FROM delivery_order_items l WHERE l.company_id=NEW.company_id AND l.delivery_order_id=NEW.delivery_order_id
      AND (l.dispatched_qty_base<>l.planned_qty_base OR NOT EXISTS(SELECT 1 FROM delivery_order_dispatch_items i
        WHERE i.company_id=l.company_id AND i.delivery_order_dispatch_id=NEW.id AND i.delivery_order_item_id=l.id
          AND i.quantity_base=l.planned_qty_base)))
    OR EXISTS(SELECT 1 FROM delivery_order_dispatch_items i
      LEFT JOIN inventory_ledger src ON src.company_id=i.company_id AND src.id=i.source_ledger_id
      LEFT JOIN inventory_ledger tr ON tr.company_id=i.company_id AND tr.id=i.transit_ledger_id
      LEFT JOIN stock_locations tl ON tl.company_id=tr.company_id AND tl.id=tr.stock_location_id
      WHERE i.company_id=NEW.company_id AND i.delivery_order_dispatch_id=NEW.id
        AND (src.id IS NULL OR tr.id IS NULL OR src.inventory_posting_id<>NEW.inventory_posting_id
          OR tr.inventory_posting_id<>NEW.inventory_posting_id OR src.qty_delta_base<>-i.quantity_base
          OR tr.qty_delta_base<>i.quantity_base OR tl.location_type<>'IN_TRANSIT'))
  THEN RAISE EXCEPTION 'Delivery dispatch is incomplete or does not match its stock movement' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER delivery_order_dispatches_complete AFTER INSERT ON delivery_order_dispatches
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_delivery_order_dispatched();

-- Zero-sum pairs also bind DELIVERY_DISPATCH (re-created from 000018 with one more type).
CREATE OR REPLACE FUNCTION enforce_transfer_posting_zero_sum() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE posting_id uuid; posting_company uuid; posting_kind varchar(32);
  out_count integer; in_count integer; net numeric(19,4);
BEGIN
  IF TG_TABLE_NAME='inventory_postings' THEN posting_id:=NEW.id;
  ELSE posting_id:=NEW.inventory_posting_id; END IF;
  posting_company:=NEW.company_id;
  SELECT posting_type INTO posting_kind FROM inventory_postings
  WHERE company_id=posting_company AND id=posting_id;
  IF posting_kind IN('TRANSFER_DISPATCH','TRANSFER_RECEIPT','DELIVERY_DISPATCH') THEN
    SELECT count(*) FILTER(WHERE movement_type='TRANSFER_OUT'),
      count(*) FILTER(WHERE movement_type='TRANSFER_IN'),COALESCE(sum(qty_delta_base),0)
      INTO out_count,in_count,net FROM inventory_ledger
      WHERE company_id=posting_company AND inventory_posting_id=posting_id;
    IF out_count=0 OR out_count<>in_count OR net<>0 THEN
      RAISE EXCEPTION 'ordinary transfer posting must contain exact zero-sum movement pairs'
        USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Sales reservation guard (re-created from 000082): adds consumption by a same-transaction
-- delivery dispatch; insertion and cancellation release are unchanged.
CREATE OR REPLACE FUNCTION guard_sales_reservation_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE consumed delivery_order_dispatch_items%ROWTYPE; witness sales_order_confirmations%ROWTYPE; cancelled sales_order_cancellations%ROWTYPE; config sales_reservation_policies%ROWTYPE; old_item jsonb;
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
       AND o.version_no=witness.order_version_before AND o.fulfillment_type='DELIVERY' AND o.settlement_intent IN ('CASH','CREDIT')
       AND l.sku_id=NEW.sku_id AND l.stock_location_id=NEW.stock_location_id AND l.qty_base=NEW.quantity_reserved_base)
   THEN RAISE EXCEPTION 'Sales reservation requires canonical confirmation witness, line and policy' USING ERRCODE='23514'; END IF;
 ELSIF NEW.quantity_consumed_base<>OLD.quantity_consumed_base THEN
   -- DLV-07: a dispatched delivery order consumes exactly its same-transaction dispatch lines.
   SELECT * INTO consumed FROM delivery_order_dispatch_items i WHERE i.company_id=NEW.company_id
     AND i.stock_reservation_id=NEW.id AND i.dispatch_txid=txid_current();
   IF consumed.id IS NULL OR OLD.status NOT IN('ACTIVE','PARTIAL')
     OR NEW.quantity_consumed_base<>OLD.quantity_consumed_base+consumed.quantity_base
     OR NEW.quantity_consumed_base>NEW.quantity_reserved_base
     OR NEW.status<>(CASE WHEN NEW.quantity_consumed_base=NEW.quantity_reserved_base THEN 'CONSUMED' ELSE 'PARTIAL' END)
     OR NEW.released_at IS DISTINCT FROM OLD.released_at OR NEW.released_by IS DISTINCT FROM OLD.released_by
   THEN RAISE EXCEPTION 'Sales reservation consumption requires its same-transaction delivery dispatch' USING ERRCODE='23514'; END IF;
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
