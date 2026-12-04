-- RET-01/02/03 (Owner decisions 2026-11-26 RET-01..04; BR-10.01..10.03, BR-10.06; Lock API RET-01
-- read, RET-02 create; Lock Database `sales_returns`, `sales_return_items`; workflow 03-F §6-§9).
-- A customer return request is made from a posted invoice line, within 7 calendar days of the
-- goods reaching the customer (invoice date for pickup, proof-of-delivery date for delivery),
-- only for products marked returnable (000089), for at most the quantity issued minus earlier
-- live returns. Its value comes from the invoice line, never from today's price. Every return is
-- approved by the Pemeriksa (F0-B, RET-03) before anything else happens; the request itself moves
-- no stock and no money (BR-10.01). Receipt, disposition and settlement are later slices.
-- Additive only: two catalog permissions without production grant, two tables and their guards.

INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000941','return.sales.read','return.sales','read','Lihat retur penjualan',false),
('5a1e0000-0000-4000-8000-000000000942','return.sales.create','return.sales','create','Ajukan retur penjualan (wajib disetujui pemeriksa)',true)
ON CONFLICT(code) DO NOTHING;

CREATE TABLE sales_returns (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  document_no varchar(64) NOT NULL,
  status varchar(24) NOT NULL CHECK(status IN ('DRAFT','REQUESTED','APPROVED','RECEIVING','RECEIVED',
    'POSTED','SETTLED','REJECTED','CANCELLED')),
  version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  sales_invoice_id uuid NOT NULL,
  sales_order_id uuid NOT NULL,
  customer_id uuid,
  requested_at timestamptz NOT NULL,
  return_type varchar(24) NOT NULL CHECK(return_type='SALES_RETURN'),
  approval_request_id uuid,
  notes text CHECK(notes IS NULL OR length(btrim(notes)) BETWEEN 1 AND 500),
  return_value numeric(19,2) NOT NULL CHECK(return_value>0),
  window_start date NOT NULL,
  approved_at timestamptz,
  approved_by uuid,
  ended_at timestamptz,
  snapshot_json jsonb NOT NULL CHECK(jsonb_typeof(snapshot_json)='object'),
  snapshot_hash char(64) NOT NULL CHECK(snapshot_hash ~ '^[a-f0-9]{64}$'),
  request_txid bigint NOT NULL DEFAULT txid_current(),
  UNIQUE(company_id,id), UNIQUE(company_id,branch_id,document_no),
  CHECK(status<>'APPROVED' OR (approved_at IS NOT NULL AND approved_by IS NOT NULL AND approved_by<>created_by)),
  CHECK(status NOT IN ('REJECTED','CANCELLED') OR ended_at IS NOT NULL),
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sales_invoice_id) REFERENCES sales_invoices(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sales_order_id) REFERENCES sales_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,approved_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX sales_returns_invoice_idx ON sales_returns(company_id,sales_invoice_id);
CREATE INDEX sales_returns_customer_idx ON sales_returns(company_id,customer_id,requested_at);
CREATE INDEX sales_returns_status_idx ON sales_returns(company_id,status);
CREATE INDEX sales_returns_approval_idx ON sales_returns(company_id,approval_request_id);

CREATE TABLE sales_return_items (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  sales_return_id uuid NOT NULL,
  line_no integer NOT NULL CHECK(line_no>0),
  sales_invoice_item_id uuid NOT NULL,
  sales_order_item_id uuid NOT NULL,
  sku_id uuid NOT NULL,
  requested_qty_base numeric(19,4) NOT NULL CHECK(requested_qty_base>0),
  received_qty_base numeric(19,4) NOT NULL DEFAULT 0 CHECK(received_qty_base>=0 AND received_qty_base<=requested_qty_base),
  condition_code varchar(24) NOT NULL DEFAULT 'PENDING' CHECK(condition_code IN ('PENDING','SELLABLE','DAMAGED','REJECTED')),
  disposition_location_id uuid,
  return_value numeric(19,2) NOT NULL CHECK(return_value>0),
  reason_code_id uuid NOT NULL,
  request_txid bigint NOT NULL DEFAULT txid_current(),
  UNIQUE(company_id,id), UNIQUE(company_id,sales_return_id,line_no),
  UNIQUE(company_id,sales_return_id,sales_invoice_item_id),
  FOREIGN KEY(company_id,sales_return_id) REFERENCES sales_returns(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sales_invoice_item_id) REFERENCES sales_invoice_items(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sales_order_item_id) REFERENCES sales_order_items(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sku_id) REFERENCES product_skus(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,disposition_location_id) REFERENCES stock_locations(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,reason_code_id) REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX sales_return_items_invoice_item_idx ON sales_return_items(company_id,sales_invoice_item_id);

-- A return still counts against the invoice line while it is requested with a live approval, or
-- approved or later; requests whose approval ended (rejected/returned/cancelled/expired) and
-- rejected or cancelled returns do not.
CREATE FUNCTION sales_return_is_live(p_status text, p_approval_status text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_status IN ('REJECTED','CANCELLED','DRAFT') THEN false
    WHEN p_status='REQUESTED' THEN coalesce(p_approval_status,'PENDING') IN ('PENDING','IN_REVIEW','APPROVED')
    ELSE true END
$$;

-- Header: born REQUESTED at version 1 in the request transaction; then only (a) binds its approval
-- request once, (b) becomes APPROVED by an independent checker in the approving transaction, or
-- (c) ends REJECTED/CANCELLED after its approval ended without approval. Identity, invoice,
-- value and snapshot never change. History is preserved.
CREATE FUNCTION guard_sales_return_write() RETURNS trigger LANGUAGE plpgsql AS $$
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
  RAISE EXCEPTION 'Sales return transition is not available' USING ERRCODE='23514';
END $$;
CREATE TRIGGER sales_returns_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_returns
  FOR EACH ROW EXECUTE FUNCTION guard_sales_return_write();
CREATE TRIGGER sales_returns_no_truncate BEFORE TRUNCATE ON sales_returns
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- At commit an APPROVED return is backed by this subject's APPROVED F0-B request.
CREATE FUNCTION check_sales_return_approved() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status<>'APPROVED' OR OLD.status<>'REQUESTED' THEN RETURN NULL; END IF;
  IF NOT EXISTS(SELECT 1 FROM approval_requests r WHERE r.company_id=NEW.company_id AND r.id=NEW.approval_request_id
      AND r.status='APPROVED' AND r.subject_type='sales.return' AND r.subject_id=NEW.id
      AND r.action_code='return.sales.create') THEN
    RAISE EXCEPTION 'Approved sales return requires its approved request' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER sales_returns_approved AFTER UPDATE ON sales_returns
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_sales_return_approved();

-- Lines are written only in the request transaction; later slices (receipt, disposition) re-create
-- this guard with their own transitions.
CREATE FUNCTION guard_sales_return_item_write() RETURNS trigger LANGUAGE plpgsql AS $$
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
  RAISE EXCEPTION 'Sales return lines change only through later return commands' USING ERRCODE='23514';
END $$;
CREATE TRIGGER sales_return_items_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_return_items
  FOR EACH ROW EXECUTE FUNCTION guard_sales_return_item_write();
CREATE TRIGGER sales_return_items_no_truncate BEFORE TRUNCATE ON sales_return_items
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- Commit check of a new request (BR-10.02/10.03/10.06): every line belongs to this invoice, is a
-- returnable product, and all live returns of the line stay within the quantity that reached the
-- customer (invoice quantity for pickup, delivered quantity for delivery); the line value never
-- exceeds the invoice line and the header value is the sum of its lines.
CREATE FUNCTION check_sales_return_request() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h sales_returns%ROWTYPE; fulfillment text;
BEGIN
  SELECT * INTO h FROM sales_returns WHERE company_id=NEW.company_id AND id=NEW.id;
  SELECT s.fulfillment_type INTO fulfillment FROM sales_orders s WHERE s.company_id=h.company_id AND s.id=h.sales_order_id;
  IF NOT EXISTS(SELECT 1 FROM sales_invoices i WHERE i.company_id=h.company_id AND i.id=h.sales_invoice_id
       AND i.sales_order_id=h.sales_order_id AND i.branch_id=h.branch_id AND i.status IN ('POSTED','LOCKED')
       AND i.customer_id IS NOT DISTINCT FROM h.customer_id)
    OR NOT EXISTS(SELECT 1 FROM sales_return_items x WHERE x.company_id=h.company_id AND x.sales_return_id=h.id)
    OR h.return_value<>(SELECT sum(x.return_value) FROM sales_return_items x WHERE x.company_id=h.company_id AND x.sales_return_id=h.id)
    OR EXISTS(SELECT 1 FROM sales_return_items x
      LEFT JOIN sales_invoice_items ii ON ii.company_id=x.company_id AND ii.id=x.sales_invoice_item_id
      LEFT JOIN sales_order_items oi ON oi.company_id=x.company_id AND oi.id=x.sales_order_item_id
      LEFT JOIN product_skus k ON k.company_id=x.company_id AND k.id=x.sku_id
      LEFT JOIN products p ON p.company_id=k.company_id AND p.id=k.product_id
      WHERE x.company_id=h.company_id AND x.sales_return_id=h.id
        AND (ii.id IS NULL OR ii.sales_invoice_id<>h.sales_invoice_id OR ii.sales_order_item_id<>x.sales_order_item_id
          OR oi.sku_id<>x.sku_id OR p.returnable IS DISTINCT FROM true
          OR (SELECT sum(y.return_value) FROM sales_return_items y JOIN sales_returns r
                ON r.company_id=y.company_id AND r.id=y.sales_return_id
              LEFT JOIN approval_requests a ON a.company_id=r.company_id AND a.id=r.approval_request_id
              WHERE y.company_id=x.company_id AND y.sales_invoice_item_id=x.sales_invoice_item_id
                AND sales_return_is_live(r.status,a.status))>ii.line_total
          OR (SELECT sum(y.requested_qty_base) FROM sales_return_items y JOIN sales_returns r
                ON r.company_id=y.company_id AND r.id=y.sales_return_id
              LEFT JOIN approval_requests a ON a.company_id=r.company_id AND a.id=r.approval_request_id
              WHERE y.company_id=x.company_id AND y.sales_invoice_item_id=x.sales_invoice_item_id
                AND sales_return_is_live(r.status,a.status))
             > CASE WHEN fulfillment='DELIVERY' THEN
                 (SELECT coalesce(sum(d.delivered_qty_base),0) FROM delivery_order_items d
                   JOIN delivery_orders o ON o.company_id=d.company_id AND o.id=d.delivery_order_id
                   WHERE d.company_id=x.company_id AND d.sales_order_item_id=x.sales_order_item_id
                     AND o.status<>'CANCELLED')
               ELSE ii.qty_base END))
  THEN RAISE EXCEPTION 'Sales return exceeds what the customer received or is not returnable' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER sales_returns_request_valid AFTER INSERT ON sales_returns
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_sales_return_request();
