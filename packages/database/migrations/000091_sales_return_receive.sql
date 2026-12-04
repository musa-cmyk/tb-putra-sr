-- RET-04/05 (Owner decision 2026-12-03: returned goods are sorted SELLABLE / DAMAGED at receipt,
-- no separate quarantine step; the counter cashier may receive too). Lock API RET-04 receive and
-- RET-05 dispose are one command here; workflow 03-F §10-§12 ("stock-in hanya terjadi ketika
-- barang fisik diterima"; DAMAGED never becomes sellable stock).
-- An APPROVED (or partly received) sales return receives physical goods per line, at most the
-- requested quantity minus what was already received:
-- - SELLABLE goes back to the sale line's stock location (free stock, SALES_RETURN_SELLABLE);
-- - DAMAGED goes to the branch's system "barang rusak" location (not sellable, SALES_RETURN_DAMAGED).
-- Both come in at the cost the goods left with (SALE_ISSUE ledger of that line). Each receipt is
-- immutable; the return becomes RECEIVING (part) or RECEIVED (all). No money moves (settlement is
-- a later slice). Additive: one catalog permission without production grant, two tables, guards.

INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000943','return.sales.receive','return.sales','receive','Terima barang retur penjualan dan pilah kondisinya',false)
ON CONFLICT(code) DO NOTHING;

-- A line received partly sellable and partly damaged is MIXED.
ALTER TABLE sales_return_items DROP CONSTRAINT sales_return_items_condition_code_check;
ALTER TABLE sales_return_items ADD CONSTRAINT sales_return_items_condition_code_check
  CHECK(condition_code IN ('PENDING','SELLABLE','DAMAGED','MIXED','REJECTED'));

CREATE TABLE sales_return_receipts (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  sales_return_id uuid NOT NULL,
  inventory_posting_id uuid NOT NULL,
  return_version_before integer NOT NULL CHECK(return_version_before>0),
  return_version_after integer NOT NULL CHECK(return_version_after=return_version_before+1),
  status_after varchar(24) NOT NULL CHECK(status_after IN ('RECEIVING','RECEIVED')),
  note text CHECK(note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500),
  actor_id uuid NOT NULL,
  received_at timestamptz NOT NULL,
  receipt_txid bigint NOT NULL DEFAULT txid_current(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,id), UNIQUE(company_id,sales_return_id,return_version_before),
  UNIQUE(company_id,inventory_posting_id),
  FOREIGN KEY(company_id,sales_return_id) REFERENCES sales_returns(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,inventory_posting_id) REFERENCES inventory_postings(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,actor_id) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE TABLE sales_return_receipt_items (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  sales_return_receipt_id uuid NOT NULL,
  sales_return_item_id uuid NOT NULL,
  condition_code varchar(24) NOT NULL CHECK(condition_code IN ('SELLABLE','DAMAGED')),
  qty_base numeric(19,4) NOT NULL CHECK(qty_base>0),
  stock_location_id uuid NOT NULL,
  ledger_id uuid NOT NULL,
  receipt_txid bigint NOT NULL DEFAULT txid_current(),
  UNIQUE(company_id,id), UNIQUE(company_id,ledger_id),
  UNIQUE(company_id,sales_return_receipt_id,sales_return_item_id,condition_code),
  FOREIGN KEY(company_id,sales_return_receipt_id) REFERENCES sales_return_receipts(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sales_return_item_id) REFERENCES sales_return_items(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,stock_location_id) REFERENCES stock_locations(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,ledger_id) REFERENCES inventory_ledger(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX sales_return_receipt_items_item_idx ON sales_return_receipt_items(company_id,sales_return_item_id);

CREATE FUNCTION guard_sales_return_receipt_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Sales return receipts are immutable' USING ERRCODE='23514'; END IF;
  IF NEW.receipt_txid<>txid_current() THEN
    RAISE EXCEPTION 'A sales return receipt is written in its own transaction' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_return_receipts_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_return_receipts
  FOR EACH ROW EXECUTE FUNCTION guard_sales_return_receipt_write();
CREATE TRIGGER sales_return_receipts_no_truncate BEFORE TRUNCATE ON sales_return_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

CREATE FUNCTION guard_sales_return_receipt_item_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Sales return receipt lines are immutable' USING ERRCODE='23514'; END IF;
  IF NEW.receipt_txid<>txid_current() OR NOT EXISTS(SELECT 1 FROM sales_return_receipts k
      WHERE k.company_id=NEW.company_id AND k.id=NEW.sales_return_receipt_id AND k.receipt_txid=txid_current()) THEN
    RAISE EXCEPTION 'Sales return receipt lines are written with their receipt' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_return_receipt_items_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_return_receipt_items
  FOR EACH ROW EXECUTE FUNCTION guard_sales_return_receipt_item_write();
CREATE TRIGGER sales_return_receipt_items_no_truncate BEFORE TRUNCATE ON sales_return_receipt_items
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- Header: as in 000090, plus APPROVED/RECEIVING -> RECEIVING/RECEIVED only with a receipt of this
-- version written in the same transaction.
CREATE OR REPLACE FUNCTION guard_sales_return_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE request_status text;
  fixed text[] := ARRAY['status','version_no','updated_at','updated_by','approval_request_id',
    'approved_at','approved_by','ended_at'];
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Sales return history is preserved' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'REQUESTED' OR NEW.version_no<>1 OR NEW.approval_request_id IS NOT NULL
      OR NEW.approved_at IS NOT NULL OR NEW.approved_by IS NOT NULL OR NEW.ended_at IS NOT NULL
      OR NEW.request_txid<>txid_current() THEN
      RAISE EXCEPTION 'A sales return starts as an unbound request' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW)-fixed) IS DISTINCT FROM (to_jsonb(OLD)-fixed) THEN
    RAISE EXCEPTION 'Sales return request facts are immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.status='REQUESTED' AND NEW.status='REQUESTED' THEN
    IF OLD.approval_request_id IS NOT NULL OR NEW.approval_request_id IS NULL
      OR NEW.version_no<>OLD.version_no OR OLD.request_txid<>txid_current()
      OR (to_jsonb(NEW)-'approval_request_id') IS DISTINCT FROM (to_jsonb(OLD)-'approval_request_id') THEN
      RAISE EXCEPTION 'A sales return binds its approval request exactly once' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.version_no<>OLD.version_no+1 OR OLD.approval_request_id IS NULL
    OR NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id OR NEW.updated_by IS NULL THEN
    RAISE EXCEPTION 'Sales return outcome keeps its approval and advances the version' USING ERRCODE='23514';
  END IF;
  SELECT status INTO request_status FROM approval_requests WHERE company_id=NEW.company_id AND id=NEW.approval_request_id;
  IF OLD.status='REQUESTED' AND NEW.status='APPROVED' THEN
    IF request_status NOT IN ('PENDING','IN_REVIEW','APPROVED') OR NEW.approved_at IS NULL
      OR NEW.approved_by IS NULL OR NEW.approved_by=OLD.created_by OR NEW.ended_at IS NOT NULL THEN
      RAISE EXCEPTION 'A sales return is approved only by an independent checker' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status='REQUESTED' AND NEW.status IN ('REJECTED','CANCELLED') THEN
    IF request_status NOT IN ('REJECTED','RETURNED','CANCELLED','EXPIRED') OR NEW.ended_at IS NULL
      OR NEW.approved_at IS NOT NULL OR NEW.approved_by IS NOT NULL
      OR (NEW.status='REJECTED')<>(request_status='REJECTED') THEN
      RAISE EXCEPTION 'Only a sales return whose approval ended can be closed' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('APPROVED','RECEIVING') AND NEW.status IN ('RECEIVING','RECEIVED') THEN
    IF NEW.approved_at IS DISTINCT FROM OLD.approved_at OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
      OR NEW.ended_at IS NOT NULL
      OR NOT EXISTS(SELECT 1 FROM sales_return_receipts k WHERE k.company_id=NEW.company_id
        AND k.sales_return_id=NEW.id AND k.receipt_txid=txid_current()
        AND k.return_version_before=OLD.version_no AND k.status_after=NEW.status) THEN
      RAISE EXCEPTION 'A sales return is received only through its receipt' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Sales return transition is not available' USING ERRCODE='23514';
END $$;

-- Lines: written with the request (000090); afterwards only the received quantity grows and the
-- condition summary follows, in a receipt transaction that has a receipt line for this line.
CREATE OR REPLACE FUNCTION guard_sales_return_item_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Sales return lines are preserved' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.received_qty_base<>0 OR NEW.condition_code<>'PENDING' OR NEW.disposition_location_id IS NOT NULL
      OR NEW.request_txid<>txid_current()
      OR NOT EXISTS(SELECT 1 FROM sales_returns h WHERE h.company_id=NEW.company_id AND h.id=NEW.sales_return_id
        AND h.status='REQUESTED' AND h.request_txid=txid_current()) THEN
      RAISE EXCEPTION 'Sales return lines are written with their request' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW)-ARRAY['received_qty_base','condition_code']) IS DISTINCT FROM
       (to_jsonb(OLD)-ARRAY['received_qty_base','condition_code'])
    OR NEW.received_qty_base<=OLD.received_qty_base OR NEW.condition_code='PENDING'
    OR NOT EXISTS(SELECT 1 FROM sales_return_receipt_items ri WHERE ri.company_id=NEW.company_id
      AND ri.sales_return_item_id=NEW.id AND ri.receipt_txid=txid_current()) THEN
    RAISE EXCEPTION 'Sales return lines change only through a receipt' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

-- Commit check of a receipt: its return moved to the recorded status; every line's received
-- quantity and condition equal what all its receipts say; each receipt line is backed by exactly
-- its own SALES_RETURN ledger movement (same SKU, quantity, location, condition), SELLABLE into
-- the sale line's location and DAMAGED into a DAMAGED location of the return's branch.
CREATE FUNCTION check_sales_return_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h sales_returns%ROWTYPE;
BEGIN
  SELECT * INTO h FROM sales_returns WHERE company_id=NEW.company_id AND id=NEW.sales_return_id;
  IF h.status<>NEW.status_after OR h.version_no<NEW.return_version_after
    OR NOT EXISTS(SELECT 1 FROM sales_return_receipt_items ri WHERE ri.company_id=NEW.company_id
      AND ri.sales_return_receipt_id=NEW.id)
    OR (NEW.status_after='RECEIVED')<>NOT EXISTS(SELECT 1 FROM sales_return_items x
      WHERE x.company_id=h.company_id AND x.sales_return_id=h.id AND x.received_qty_base<x.requested_qty_base)
    OR EXISTS(SELECT 1 FROM sales_return_items x
      LEFT JOIN LATERAL (SELECT sum(ri.qty_base) qty,
          bool_or(ri.condition_code='SELLABLE') s, bool_or(ri.condition_code='DAMAGED') d
        FROM sales_return_receipt_items ri WHERE ri.company_id=x.company_id AND ri.sales_return_item_id=x.id) got ON true
      WHERE x.company_id=h.company_id AND x.sales_return_id=h.id
        AND (x.received_qty_base<>coalesce(got.qty,0)
          OR x.condition_code<>CASE WHEN got.qty IS NULL THEN 'PENDING' WHEN got.s AND got.d THEN 'MIXED'
               WHEN got.s THEN 'SELLABLE' ELSE 'DAMAGED' END))
    OR EXISTS(SELECT 1 FROM sales_return_receipt_items ri
      JOIN sales_return_items x ON x.company_id=ri.company_id AND x.id=ri.sales_return_item_id
      JOIN sales_order_items oi ON oi.company_id=x.company_id AND oi.id=x.sales_order_item_id
      LEFT JOIN inventory_ledger l ON l.company_id=ri.company_id AND l.id=ri.ledger_id
      LEFT JOIN stock_locations loc ON loc.company_id=ri.company_id AND loc.id=ri.stock_location_id
      WHERE ri.company_id=NEW.company_id AND ri.sales_return_receipt_id=NEW.id
        AND (x.sales_return_id<>NEW.sales_return_id OR l.id IS NULL
          OR l.inventory_posting_id<>NEW.inventory_posting_id OR l.sku_id<>x.sku_id
          OR l.stock_location_id<>ri.stock_location_id OR l.qty_delta_base<>ri.qty_base
          OR l.reference_type<>'SALES_RETURN_RECEIPT' OR l.reference_id<>NEW.id OR l.reference_line_id<>ri.id
          OR l.movement_type<>CASE ri.condition_code WHEN 'SELLABLE' THEN 'SALES_RETURN_SELLABLE'
               ELSE 'SALES_RETURN_DAMAGED' END
          OR (ri.condition_code='SELLABLE' AND ri.stock_location_id<>oi.stock_location_id)
          OR (ri.condition_code='DAMAGED' AND (loc.location_type<>'DAMAGED' OR loc.branch_id<>h.branch_id
               OR loc.sellable))))
    OR (SELECT count(*) FROM inventory_ledger l WHERE l.company_id=NEW.company_id
          AND l.inventory_posting_id=NEW.inventory_posting_id)
       <>(SELECT count(*) FROM sales_return_receipt_items ri WHERE ri.company_id=NEW.company_id
          AND ri.sales_return_receipt_id=NEW.id)
  THEN RAISE EXCEPTION 'Sales return receipt does not match its stock movement' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER sales_return_receipts_valid AFTER INSERT ON sales_return_receipts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_sales_return_receipt();
