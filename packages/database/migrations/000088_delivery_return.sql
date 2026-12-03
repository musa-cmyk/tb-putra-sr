-- DLV-08/10/11: delivery failure, return to warehouse, close (Lock API DLV-08 attempts
-- `delivery.attempt.create`, DLV-10 return-to-warehouse `delivery.return`, DLV-11 close
-- `delivery.close`; workflow 03-E step 09: "stock kembali hanya setelah physical return verified";
-- Owner decision 2026-11-30: goods that come back become free stock; the customer's money or
-- remaining goods are settled through sales returns/refunds, not by a new surat jalan).
-- Failure records the reason (reason_codes module `delivery.fail`); the goods stay IN_TRANSIT.
-- Return moves every undelivered quantity (dispatched - delivered) from IN_TRANSIT back to the
-- sale line's warehouse location as zero-sum DELIVERY_RETURN pairs (cost carried back). Close is
-- the final reconciled state. Additive: catalog permissions, witness tables, one posting type,
-- re-created guards that only add transitions.

INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000938','delivery.attempt.create','delivery.attempt','create','Catat hasil percobaan kirim (kirim gagal)',false),
('5a1e0000-0000-4000-8000-000000000939','delivery.return','delivery','return','Terima kembali barang surat jalan di gudang',false),
('5a1e0000-0000-4000-8000-000000000940','delivery.close','delivery','close','Tutup surat jalan yang sudah selesai',false)
ON CONFLICT(code) DO NOTHING;

ALTER TABLE inventory_postings DROP CONSTRAINT inventory_postings_posting_type_ck;
ALTER TABLE inventory_postings ADD CONSTRAINT inventory_postings_posting_type_ck CHECK (
  posting_type IN (
    'OPENING_BALANCE','STOCK_ADJUSTMENT','STOCK_OPNAME','TRANSFER_DISPATCH',
    'TRANSFER_RECEIPT','TRANSFER_DISCREPANCY','PURCHASE_RECEIPT','PURCHASE_RETURN',
    'SALE_ISSUE','SALES_RETURN','WRITE_OFF','REVERSAL','DELIVERY_DISPATCH','DELIVERY_RETURN'
  )
);

CREATE TABLE delivery_order_failures (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  delivery_order_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  reason_code_id uuid NOT NULL,
  note text CHECK(note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500),
  order_version_before integer NOT NULL CHECK(order_version_before>0),
  order_version_after integer NOT NULL CHECK(order_version_after=order_version_before+1),
  actor_id uuid NOT NULL,
  failed_at timestamptz NOT NULL,
  failure_txid bigint NOT NULL DEFAULT txid_current(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,id), UNIQUE(company_id,delivery_order_id), UNIQUE(company_id,attempt_id),
  FOREIGN KEY(company_id,delivery_order_id) REFERENCES delivery_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,attempt_id) REFERENCES delivery_attempts(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,reason_code_id) REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,actor_id) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE TABLE delivery_order_returns (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  delivery_order_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  inventory_posting_id uuid NOT NULL,
  order_version_before integer NOT NULL CHECK(order_version_before>0),
  order_version_after integer NOT NULL CHECK(order_version_after=order_version_before+1),
  actor_id uuid NOT NULL,
  returned_at timestamptz NOT NULL,
  return_txid bigint NOT NULL DEFAULT txid_current(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,id), UNIQUE(company_id,delivery_order_id),
  FOREIGN KEY(company_id,delivery_order_id) REFERENCES delivery_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,attempt_id) REFERENCES delivery_attempts(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,inventory_posting_id) REFERENCES inventory_postings(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,actor_id) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE TABLE delivery_order_return_items (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  delivery_order_return_id uuid NOT NULL,
  delivery_order_item_id uuid NOT NULL,
  returned_qty_base numeric(19,4) NOT NULL CHECK(returned_qty_base>0),
  transit_ledger_id uuid NOT NULL,
  warehouse_ledger_id uuid NOT NULL,
  return_txid bigint NOT NULL DEFAULT txid_current(),
  UNIQUE(company_id,id), UNIQUE(company_id,delivery_order_item_id),
  FOREIGN KEY(company_id,delivery_order_return_id) REFERENCES delivery_order_returns(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,delivery_order_item_id) REFERENCES delivery_order_items(company_id,id) ON DELETE RESTRICT
);
CREATE TABLE delivery_order_closures (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  delivery_order_id uuid NOT NULL,
  order_version_before integer NOT NULL CHECK(order_version_before>0),
  order_version_after integer NOT NULL CHECK(order_version_after=order_version_before+1),
  actor_id uuid NOT NULL,
  closed_at timestamptz NOT NULL,
  closure_txid bigint NOT NULL DEFAULT txid_current(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,id), UNIQUE(company_id,delivery_order_id),
  FOREIGN KEY(company_id,delivery_order_id) REFERENCES delivery_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,actor_id) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE TRIGGER delivery_order_failures_immutable BEFORE UPDATE OR DELETE ON delivery_order_failures
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER delivery_order_failures_no_truncate BEFORE TRUNCATE ON delivery_order_failures
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER delivery_order_returns_immutable BEFORE UPDATE OR DELETE ON delivery_order_returns
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER delivery_order_returns_no_truncate BEFORE TRUNCATE ON delivery_order_returns
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER delivery_order_return_items_immutable BEFORE UPDATE OR DELETE ON delivery_order_return_items
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER delivery_order_return_items_no_truncate BEFORE TRUNCATE ON delivery_order_return_items
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER delivery_order_closures_immutable BEFORE UPDATE OR DELETE ON delivery_order_closures
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER delivery_order_closures_no_truncate BEFORE TRUNCATE ON delivery_order_closures
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- Commit check: every undelivered quantity came back to the sale line's warehouse location
-- from IN_TRANSIT in this return's posting; nothing delivered is returned.
CREATE FUNCTION check_delivery_order_returned() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d delivery_orders%ROWTYPE;
BEGIN
  SELECT * INTO d FROM delivery_orders WHERE company_id=NEW.company_id AND id=NEW.delivery_order_id;
  IF d.status<>'RETURNED'
    OR NOT EXISTS(SELECT 1 FROM inventory_postings p WHERE p.company_id=NEW.company_id AND p.id=NEW.inventory_posting_id
      AND p.posting_type='DELIVERY_RETURN' AND p.reference_type='DELIVERY_RETURN' AND p.reference_id=NEW.id)
    OR NOT EXISTS(SELECT 1 FROM delivery_order_return_items i WHERE i.company_id=NEW.company_id
      AND i.delivery_order_return_id=NEW.id)
    OR EXISTS(SELECT 1 FROM delivery_order_items l WHERE l.company_id=NEW.company_id AND l.delivery_order_id=NEW.delivery_order_id
      AND l.returned_qty_base<>l.dispatched_qty_base-l.delivered_qty_base)
    OR EXISTS(SELECT 1 FROM delivery_order_return_items i
      JOIN delivery_order_items l ON l.company_id=i.company_id AND l.id=i.delivery_order_item_id
      JOIN sales_order_items s ON s.company_id=l.company_id AND s.id=l.sales_order_item_id
      LEFT JOIN inventory_ledger t ON t.company_id=i.company_id AND t.id=i.transit_ledger_id
      LEFT JOIN stock_locations tl ON tl.company_id=t.company_id AND tl.id=t.stock_location_id
      LEFT JOIN inventory_ledger w ON w.company_id=i.company_id AND w.id=i.warehouse_ledger_id
      WHERE i.company_id=NEW.company_id AND i.delivery_order_return_id=NEW.id
        AND (t.id IS NULL OR w.id IS NULL OR t.inventory_posting_id<>NEW.inventory_posting_id
          OR w.inventory_posting_id<>NEW.inventory_posting_id OR t.qty_delta_base<>-i.returned_qty_base
          OR w.qty_delta_base<>i.returned_qty_base OR tl.location_type<>'IN_TRANSIT'
          OR w.stock_location_id<>s.stock_location_id))
  THEN RAISE EXCEPTION 'Return to warehouse is incomplete or does not match its stock movement' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER delivery_order_returns_complete AFTER INSERT ON delivery_order_returns
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_delivery_order_returned();

-- Re-created: zero-sum pairs also bind DELIVERY_RETURN; header, line and attempt guards add the
-- failure, return and close transitions (everything else copied from 000086/000087).
CREATE OR REPLACE FUNCTION enforce_transfer_posting_zero_sum() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE posting_id uuid; posting_company uuid; posting_kind varchar(32);
  out_count integer; in_count integer; net numeric(19,4);
BEGIN
  IF TG_TABLE_NAME='inventory_postings' THEN posting_id:=NEW.id;
  ELSE posting_id:=NEW.inventory_posting_id; END IF;
  posting_company:=NEW.company_id;
  SELECT posting_type INTO posting_kind FROM inventory_postings
  WHERE company_id=posting_company AND id=posting_id;
  IF posting_kind IN('TRANSFER_DISPATCH','TRANSFER_RECEIPT','DELIVERY_DISPATCH','DELIVERY_RETURN') THEN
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

CREATE OR REPLACE FUNCTION guard_delivery_order_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c delivery_order_cancellations%ROWTYPE; r delivery_order_ready_marks%ROWTYPE;
  k delivery_order_completions%ROWTYPE; fl delivery_order_failures%ROWTYPE;
  rt delivery_order_returns%ROWTYPE; cl delivery_order_closures%ROWTYPE;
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
  IF OLD.status='OUT_FOR_DELIVERY' AND NEW.status IN('DELIVERED','PARTIAL_DELIVERED') THEN
    SELECT * INTO k FROM delivery_order_completions WHERE company_id=NEW.company_id AND delivery_order_id=NEW.id;
    IF k.id IS NULL OR k.completion_txid<>txid_current() OR k.result_status<>NEW.status
      OR k.order_version_before<>OLD.version_no OR k.order_version_after<>NEW.version_no
      OR NEW.updated_by IS DISTINCT FROM k.actor_id
      OR (to_jsonb(NEW)-fixed) IS DISTINCT FROM (to_jsonb(OLD)-fixed)
    THEN RAISE EXCEPTION 'Delivery completion requires its same-transaction witness and unchanged fields' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status='OUT_FOR_DELIVERY' AND NEW.status='FAILED' THEN
    SELECT * INTO fl FROM delivery_order_failures WHERE company_id=NEW.company_id AND delivery_order_id=NEW.id;
    IF fl.id IS NULL OR fl.failure_txid<>txid_current()
      OR fl.order_version_before<>OLD.version_no OR fl.order_version_after<>NEW.version_no
      OR NEW.updated_by IS DISTINCT FROM fl.actor_id
      OR (to_jsonb(NEW)-fixed) IS DISTINCT FROM (to_jsonb(OLD)-fixed)
    THEN RAISE EXCEPTION 'Delivery failure requires its same-transaction witness and unchanged fields' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN('FAILED','PARTIAL_DELIVERED') AND NEW.status='RETURNED' THEN
    SELECT * INTO rt FROM delivery_order_returns WHERE company_id=NEW.company_id AND delivery_order_id=NEW.id;
    IF rt.id IS NULL OR rt.return_txid<>txid_current()
      OR rt.order_version_before<>OLD.version_no OR rt.order_version_after<>NEW.version_no
      OR NEW.updated_by IS DISTINCT FROM rt.actor_id
      OR (to_jsonb(NEW)-fixed) IS DISTINCT FROM (to_jsonb(OLD)-fixed)
    THEN RAISE EXCEPTION 'Return to warehouse requires its same-transaction witness and unchanged fields' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN('DELIVERED','RETURNED') AND NEW.status='CLOSED' THEN
    SELECT * INTO cl FROM delivery_order_closures WHERE company_id=NEW.company_id AND delivery_order_id=NEW.id;
    IF cl.id IS NULL OR cl.closure_txid<>txid_current()
      OR cl.order_version_before<>OLD.version_no OR cl.order_version_after<>NEW.version_no
      OR NEW.updated_by IS DISTINCT FROM cl.actor_id
      OR (to_jsonb(NEW)-fixed) IS DISTINCT FROM (to_jsonb(OLD)-fixed)
    THEN RAISE EXCEPTION 'Delivery close requires its same-transaction witness and unchanged fields' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'delivery writer is unavailable for this transition' USING ERRCODE='23514';
END $$;

CREATE OR REPLACE FUNCTION guard_delivery_order_item_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'delivery lines are changed only by later delivery commands' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' AND OLD.dispatched_qty_base<>0 AND NEW.returned_qty_base<>OLD.returned_qty_base THEN
    IF OLD.returned_qty_base<>0 OR NEW.returned_qty_base<>OLD.dispatched_qty_base-OLD.delivered_qty_base
      OR NEW.returned_qty_base<=0
      OR (to_jsonb(NEW)-'returned_qty_base') IS DISTINCT FROM (to_jsonb(OLD)-'returned_qty_base')
      OR NOT EXISTS(SELECT 1 FROM delivery_order_return_items i WHERE i.company_id=NEW.company_id
        AND i.delivery_order_item_id=NEW.id AND i.return_txid=txid_current() AND i.returned_qty_base=NEW.returned_qty_base)
    THEN RAISE EXCEPTION 'delivery lines are changed only by later delivery commands' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='UPDATE' AND OLD.dispatched_qty_base<>0 THEN
    IF OLD.delivered_qty_base<>0 OR NEW.delivered_qty_base<0 OR NEW.delivered_qty_base>OLD.dispatched_qty_base
      OR (to_jsonb(NEW)-'delivered_qty_base') IS DISTINCT FROM (to_jsonb(OLD)-'delivered_qty_base')
      OR NOT EXISTS(SELECT 1 FROM delivery_order_completion_items i WHERE i.company_id=NEW.company_id
        AND i.delivery_order_item_id=NEW.id AND i.completion_txid=txid_current() AND i.delivered_qty_base=NEW.delivered_qty_base)
    THEN RAISE EXCEPTION 'delivery lines are changed only by later delivery commands' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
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

CREATE OR REPLACE FUNCTION guard_delivery_attempt_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'delivery attempts change only through later delivery commands' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' AND OLD.outcome='IN_PROGRESS' AND NEW.outcome='FAILED' THEN
    IF (to_jsonb(NEW)-ARRAY['outcome','completed_at','failure_reason_code_id'])
         IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['outcome','completed_at','failure_reason_code_id'])
      OR NOT EXISTS(SELECT 1 FROM delivery_order_failures f WHERE f.company_id=NEW.company_id
        AND f.attempt_id=NEW.id AND f.failure_txid=txid_current() AND f.failed_at=NEW.completed_at
        AND f.reason_code_id=NEW.failure_reason_code_id)
    THEN RAISE EXCEPTION 'delivery attempts change only through later delivery commands' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='UPDATE' AND OLD.outcome IN('FAILED','PARTIAL_DELIVERED') AND OLD.return_received_at IS NULL
    AND NEW.return_received_at IS NOT NULL THEN
    IF (to_jsonb(NEW)-'return_received_at') IS DISTINCT FROM (to_jsonb(OLD)-'return_received_at')
      OR NOT EXISTS(SELECT 1 FROM delivery_order_returns r WHERE r.company_id=NEW.company_id
        AND r.attempt_id=NEW.id AND r.return_txid=txid_current() AND r.returned_at=NEW.return_received_at)
    THEN RAISE EXCEPTION 'delivery attempts change only through later delivery commands' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.outcome<>'IN_PROGRESS' OR NEW.outcome NOT IN('DELIVERED','PARTIAL_DELIVERED')
      OR (to_jsonb(NEW)-ARRAY['outcome','completed_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['outcome','completed_at'])
      OR NOT EXISTS(SELECT 1 FROM delivery_order_completions k WHERE k.company_id=NEW.company_id
        AND k.attempt_id=NEW.id AND k.completion_txid=txid_current() AND k.result_status=NEW.outcome
        AND k.completed_at=NEW.completed_at)
    THEN RAISE EXCEPTION 'delivery attempts change only through later delivery commands' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.attempt_no<>1 OR NEW.outcome<>'IN_PROGRESS' OR NEW.dispatch_at IS NULL
    OR NEW.arrived_at IS NOT NULL OR NEW.completed_at IS NOT NULL OR NEW.failure_reason_code_id IS NOT NULL
    OR NEW.return_received_at IS NOT NULL
    OR NOT EXISTS(SELECT 1 FROM delivery_order_dispatches w WHERE w.company_id=NEW.company_id
      AND w.delivery_order_id=NEW.delivery_order_id AND w.attempt_id=NEW.id AND w.dispatch_txid=txid_current()
      AND w.dispatched_at=NEW.dispatch_at)
  THEN RAISE EXCEPTION 'Delivery attempt requires its same-transaction dispatch' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
