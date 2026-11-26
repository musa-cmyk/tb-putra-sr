-- DLV-02b: surat jalan (delivery order) from a posted delivery sale — Lock API DLV-02 (create one
-- split from a sales order) and the cancellation part of DLV-04 (WAITING only). BR-09.01 (only
-- quantity still to deliver, valid address), BR-09.02 (recipient/address snapshot), BR-09.05
-- (split/partial: one sale, many delivery orders, per-line quantity), BR-09.11 (cancel before
-- dispatch). Owner decision OPERATIONS_POLICY_OWNER_DECISION_2026-11-26 (DLV-03 partial allowed).
-- No stock or financial effect: the sale's reservations stay as they are until dispatch.
-- Additive: two catalog permissions (no grant), two append-only witness tables, guards.

INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000931','delivery.order.create','delivery.order','create','Buat surat jalan dari faktur penjualan antar',false),
('5a1e0000-0000-4000-8000-000000000932','delivery.order.update','delivery.order','update','Batalkan surat jalan yang belum berangkat',false)
ON CONFLICT(code) DO NOTHING;

-- Creation witness: who created the delivery order, from which posted invoice, and the recipient
-- and address exactly as printed (the customer address may change later; this does not).
CREATE TABLE delivery_order_creations (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  delivery_order_id uuid NOT NULL,
  sales_order_id uuid NOT NULL,
  sales_invoice_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  actor_session_id uuid NOT NULL,
  recipient_name varchar(160) NOT NULL CHECK(length(btrim(recipient_name))>0),
  recipient_phone varchar(32) NOT NULL CHECK(recipient_phone ~ '^\+?[0-9][0-9 -]{5,30}$'),
  address_version integer NOT NULL CHECK(address_version>0),
  address_text text NOT NULL CHECK(length(btrim(address_text))>0),
  snapshot_json jsonb NOT NULL CHECK(jsonb_typeof(snapshot_json)='object'),
  snapshot_hash varchar(64) NOT NULL CHECK(snapshot_hash ~ '^[0-9a-f]{64}$'),
  creation_txid bigint NOT NULL DEFAULT txid_current(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,id), UNIQUE(company_id,delivery_order_id),
  FOREIGN KEY(company_id,delivery_order_id) REFERENCES delivery_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sales_order_id) REFERENCES sales_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sales_invoice_id) REFERENCES sales_invoices(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,actor_id) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,actor_session_id) REFERENCES user_sessions(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX delivery_order_creations_sale_idx ON delivery_order_creations(company_id,sales_order_id);
CREATE TRIGGER delivery_order_creations_immutable BEFORE UPDATE OR DELETE ON delivery_order_creations
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER delivery_order_creations_no_truncate BEFORE TRUNCATE ON delivery_order_creations
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- Cancellation witness (WAITING -> CANCELLED only; after dispatch the RTW/reversal path applies).
CREATE TABLE delivery_order_cancellations (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  delivery_order_id uuid NOT NULL,
  order_version_before integer NOT NULL CHECK(order_version_before>0),
  order_version_after integer NOT NULL CHECK(order_version_after=order_version_before+1),
  reason_code_id uuid NOT NULL,
  note text CHECK(note IS NULL OR length(btrim(note))>0),
  actor_id uuid NOT NULL,
  actor_session_id uuid NOT NULL,
  cancelled_at timestamptz NOT NULL,
  cancellation_txid bigint NOT NULL DEFAULT txid_current(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,id), UNIQUE(company_id,delivery_order_id),
  FOREIGN KEY(company_id,delivery_order_id) REFERENCES delivery_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,reason_code_id) REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,actor_id) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,actor_session_id) REFERENCES user_sessions(company_id,id) ON DELETE RESTRICT
);
CREATE TRIGGER delivery_order_cancellations_immutable BEFORE UPDATE OR DELETE ON delivery_order_cancellations
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER delivery_order_cancellations_no_truncate BEFORE TRUNCATE ON delivery_order_cancellations
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- Header writer guard: a delivery order is born WAITING in its creation transaction and may only
-- move WAITING -> CANCELLED with this transaction's cancellation witness. Other transitions
-- (prepare, assign, dispatch, POD) belong to later slices and stay closed. History is kept.
CREATE FUNCTION guard_delivery_order_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c delivery_order_cancellations%ROWTYPE;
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
  RAISE EXCEPTION 'delivery writer is unavailable for this transition' USING ERRCODE='23514';
END $$;
CREATE TRIGGER delivery_orders_writer_guard BEFORE INSERT OR UPDATE OR DELETE ON delivery_orders
  FOR EACH ROW EXECUTE FUNCTION guard_delivery_order_write();

-- Lines: inserted only for a WAITING order created in this transaction; never changed here.
CREATE FUNCTION guard_delivery_order_item_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'delivery lines are changed only by later delivery commands' USING ERRCODE='23514'; END IF;
  IF NEW.planned_qty_base<=0 OR NEW.dispatched_qty_base<>0 OR NEW.delivered_qty_base<>0 OR NEW.returned_qty_base<>0
    OR NOT EXISTS(SELECT 1 FROM delivery_order_creations w JOIN delivery_orders d
      ON d.company_id=w.company_id AND d.id=w.delivery_order_id
      WHERE w.company_id=NEW.company_id AND w.delivery_order_id=NEW.delivery_order_id
        AND w.creation_txid=txid_current() AND d.status='WAITING' AND d.version_no=1)
  THEN RAISE EXCEPTION 'Delivery line requires its WAITING order created in this transaction' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER delivery_order_items_writer_guard BEFORE INSERT OR UPDATE OR DELETE ON delivery_order_items
  FOR EACH ROW EXECUTE FUNCTION guard_delivery_order_item_write();
CREATE TRIGGER delivery_order_items_no_truncate BEFORE TRUNCATE ON delivery_order_items
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER delivery_orders_no_truncate BEFORE TRUNCATE ON delivery_orders
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- At commit a new delivery order must reconcile with its posted delivery sale: same branch and
-- customer, an active address of that customer, the warehouse holding every line's reservation,
-- at least one line, every line from that sale with the same SKU, and — summed over all delivery
-- orders of the sale that are not cancelled — never more than the quantity sold (BR-09.01/09.05).
CREATE FUNCTION check_delivery_order_created() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE w delivery_order_creations%ROWTYPE;
BEGIN
  SELECT * INTO w FROM delivery_order_creations WHERE company_id=NEW.company_id AND delivery_order_id=NEW.id;
  IF w.id IS NULL OR w.creation_txid<>txid_current() OR w.actor_id IS DISTINCT FROM NEW.created_by
    OR w.sales_order_id<>NEW.sales_order_id
    OR NOT EXISTS(SELECT 1 FROM sales_orders s JOIN sales_invoices i ON i.company_id=s.company_id AND i.sales_order_id=s.id
      WHERE s.company_id=NEW.company_id AND s.id=NEW.sales_order_id AND s.status='POSTED' AND s.fulfillment_type='DELIVERY'
        AND s.branch_id=NEW.branch_id AND s.customer_id IS NOT DISTINCT FROM NEW.customer_id
        AND i.id=w.sales_invoice_id AND i.status IN ('POSTED','LOCKED'))
    OR NOT EXISTS(SELECT 1 FROM customer_addresses a WHERE a.company_id=NEW.company_id AND a.id=NEW.delivery_address_id
      AND a.customer_id=NEW.customer_id AND a.active AND a.deleted_at IS NULL AND a.version_no=w.address_version)
    OR NOT EXISTS(SELECT 1 FROM delivery_order_items i WHERE i.company_id=NEW.company_id AND i.delivery_order_id=NEW.id)
    OR EXISTS(SELECT 1 FROM delivery_order_items i
      LEFT JOIN sales_order_items l ON l.company_id=i.company_id AND l.id=i.sales_order_item_id
        AND l.sales_order_id=NEW.sales_order_id AND l.sku_id=i.sku_id
      LEFT JOIN stock_locations sl ON sl.company_id=l.company_id AND sl.id=l.stock_location_id
      WHERE i.company_id=NEW.company_id AND i.delivery_order_id=NEW.id
        AND (l.id IS NULL OR sl.warehouse_id IS DISTINCT FROM NEW.source_warehouse_id
          OR (SELECT coalesce(sum(x.planned_qty_base),0) FROM delivery_order_items x
              JOIN delivery_orders d ON d.company_id=x.company_id AND d.id=x.delivery_order_id
              WHERE x.company_id=l.company_id AND x.sales_order_item_id=l.id AND d.status<>'CANCELLED')>l.qty_base))
    OR (SELECT count(*) FROM delivery_order_items i WHERE i.company_id=NEW.company_id AND i.delivery_order_id=NEW.id)
       <>(SELECT count(DISTINCT sales_order_item_id) FROM delivery_order_items i WHERE i.company_id=NEW.company_id AND i.delivery_order_id=NEW.id)
  THEN RAISE EXCEPTION 'Delivery order must come from its posted delivery sale within the quantity still to deliver' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER delivery_orders_created_complete AFTER INSERT ON delivery_orders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_delivery_order_created();
