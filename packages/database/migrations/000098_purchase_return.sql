-- AP-03 (Owner decision 2026-12-04 nomor 2: retur pembelian dibuat sekarang; PRD-PUR-007,
-- BR-08.09, PUR-16/17, Return workflow sections 17-19, Lock Database purchase_returns /
-- purchase_return_items): goods are returned to the supplier from a posted goods receipt line.
-- Requesting changes nothing; dispatch issues the stock (inventory PURCHASE_RETURN through the
-- canonical physical-return port) and settles at the same time:
--   * goods not yet invoiced: the billable quantity of the receipt line shrinks (NOT_INVOICED);
--   * goods on a posted supplier invoice: the payable is reduced (PAYABLE_OFFSET, payable_ledger
--     RETURN_CREDIT at the invoice price, invoice caches like a payment).
-- Supplier refunds and credit notes for already-paid invoices are not built yet (refused).
-- Owner 2026-12-05: every purchase return is approved by the Pemeriksa (F0-B subject
-- purchase.return, action purchase.return.create) before the goods can be sent.
-- NOT_INVOICED is an additive settlement value next to the locked CREDIT_NOTE/REFUND/PAYABLE_OFFSET.

INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000950','purchase.return.read','purchase','return.read','Lihat retur pembelian ke pemasok',false),
('5a1e0000-0000-4000-8000-000000000951','purchase.return.create','purchase','return.create','Ajukan retur pembelian ke pemasok',false),
('5a1e0000-0000-4000-8000-000000000952','purchase.return.dispatch','purchase','return.dispatch','Kirim barang retur ke pemasok (stok keluar, hutang berkurang)',true)
ON CONFLICT(code) DO NOTHING;

ALTER TABLE supplier_invoice_items ADD CONSTRAINT supplier_invoice_items_company_id_uq UNIQUE(company_id,id);

CREATE TABLE purchase_returns (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  supplier_id uuid NOT NULL,
  goods_receipt_id uuid NOT NULL,
  return_date date NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'REQUESTED' CHECK(status IN ('REQUESTED','APPROVED','DISPATCHED','CANCELLED')),
  settlement_type varchar(24) CHECK(settlement_type IN ('CREDIT_NOTE','REFUND','PAYABLE_OFFSET','NOT_INVOICED')),
  approval_request_id uuid,
  reason_code_id uuid NOT NULL,
  notes text CHECK(notes IS NULL OR length(notes)<=500),
  return_value numeric(19,2) NOT NULL DEFAULT 0 CHECK(return_value>=0),
  offset_amount numeric(19,2) NOT NULL DEFAULT 0 CHECK(offset_amount>=0),
  inventory_posting_id uuid,
  payable_posting_id uuid,
  dispatched_at timestamptz,
  dispatched_by uuid,
  dispatch_txid bigint,
  version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  UNIQUE(company_id,id),
  CHECK((status='DISPATCHED')=(dispatched_at IS NOT NULL AND dispatched_by IS NOT NULL AND settlement_type IS NOT NULL
    AND inventory_posting_id IS NOT NULL AND dispatch_txid IS NOT NULL)),
  CHECK((offset_amount>0)=(payable_posting_id IS NOT NULL)),
  CHECK(settlement_type IS NULL OR (settlement_type='PAYABLE_OFFSET')=(offset_amount>0)),
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,warehouse_id) REFERENCES warehouses(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,supplier_id) REFERENCES suppliers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,goods_receipt_id) REFERENCES goods_receipts(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,reason_code_id) REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,inventory_posting_id) REFERENCES inventory_postings(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,dispatched_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX purchase_returns_supplier_date_idx ON purchase_returns(supplier_id,return_date);
CREATE INDEX purchase_returns_receipt_idx ON purchase_returns(goods_receipt_id);

CREATE TABLE purchase_return_items (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  purchase_return_id uuid NOT NULL,
  line_no integer NOT NULL CHECK(line_no>0),
  goods_receipt_item_id uuid NOT NULL,
  sku_id uuid NOT NULL,
  qty_base numeric(19,4) NOT NULL CHECK(qty_base>0),
  unit_cost numeric(19,6) NOT NULL CHECK(unit_cost>=0),
  reason_code_id uuid NOT NULL,
  supplier_invoice_item_id uuid,
  offset_qty_base numeric(19,4) NOT NULL DEFAULT 0 CHECK(offset_qty_base>=0 AND offset_qty_base<=qty_base),
  offset_amount numeric(19,2) NOT NULL DEFAULT 0 CHECK(offset_amount>=0),
  UNIQUE(company_id,id), UNIQUE(purchase_return_id,line_no), UNIQUE(purchase_return_id,goods_receipt_item_id),
  CHECK((offset_qty_base>0)=(supplier_invoice_item_id IS NOT NULL)),
  FOREIGN KEY(company_id,purchase_return_id) REFERENCES purchase_returns(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,goods_receipt_item_id) REFERENCES goods_receipt_items(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sku_id) REFERENCES product_skus(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,reason_code_id) REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,supplier_invoice_item_id) REFERENCES supplier_invoice_items(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX purchase_return_items_receipt_line_idx ON purchase_return_items(goods_receipt_item_id);

-- Requested lines are fixed; only the offset found at dispatch is filled in, once, in that transaction.
CREATE FUNCTION guard_purchase_return_item() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent text; txid bigint;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Purchase return lines are preserved' USING ERRCODE='23514'; END IF;
  SELECT status,dispatch_txid INTO parent,txid FROM purchase_returns WHERE company_id=NEW.company_id AND id=NEW.purchase_return_id;
  IF TG_OP='INSERT' THEN
    IF parent IS DISTINCT FROM 'REQUESTED' OR NEW.offset_qty_base<>0 OR NEW.supplier_invoice_item_id IS NOT NULL THEN
      RAISE EXCEPTION 'Purchase return lines are written with the request' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW)-ARRAY['supplier_invoice_item_id','offset_qty_base','offset_amount'])
       IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['supplier_invoice_item_id','offset_qty_base','offset_amount'])
     OR OLD.supplier_invoice_item_id IS NOT NULL OR parent<>'APPROVED' THEN
    RAISE EXCEPTION 'Purchase return lines are immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_return_items_guard BEFORE INSERT OR UPDATE OR DELETE ON purchase_return_items
  FOR EACH ROW EXECUTE FUNCTION guard_purchase_return_item();

CREATE FUNCTION guard_purchase_return_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE request_status text; mutable text[] := ARRAY['status','version_no','settlement_type','offset_amount',
  'inventory_posting_id','payable_posting_id','dispatched_at','dispatched_by','dispatch_txid','approval_request_id'];
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Purchase return history is preserved' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'REQUESTED' OR NEW.version_no<>1 OR NEW.dispatched_at IS NOT NULL OR NEW.offset_amount<>0 THEN
      RAISE EXCEPTION 'A purchase return starts as a request' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW)-mutable) IS DISTINCT FROM (to_jsonb(OLD)-mutable) THEN
    RAISE EXCEPTION 'Purchase return facts are immutable' USING ERRCODE='23514';
  END IF;
  SELECT status INTO request_status FROM approval_requests WHERE company_id=NEW.company_id AND id=NEW.approval_request_id;
  -- The approval is bound once to the new request, without a version change.
  IF OLD.status='REQUESTED' AND NEW.status='REQUESTED' AND OLD.approval_request_id IS NULL
    AND NEW.approval_request_id IS NOT NULL AND NEW.version_no=OLD.version_no
    AND request_status IN ('PENDING','IN_REVIEW') THEN RETURN NEW; END IF;
  IF NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id OR NEW.version_no<>OLD.version_no+1 THEN
    RAISE EXCEPTION 'Purchase return facts are immutable' USING ERRCODE='23514';
  END IF;
  -- The Pemeriksa approved (F0-B activation).
  IF OLD.status='REQUESTED' AND NEW.status='APPROVED' AND request_status IN ('PENDING','IN_REVIEW','APPROVED')
    THEN RETURN NEW; END IF;
  IF OLD.status='APPROVED' AND NEW.status='DISPATCHED' AND NEW.dispatch_txid=txid_current()
    AND request_status='APPROVED' THEN RETURN NEW; END IF;
  -- A request the Pemeriksa did not approve, or an approved one not sent, can be cancelled.
  IF NEW.status='CANCELLED' AND NEW.dispatched_at IS NULL AND NEW.offset_amount=0
    AND (OLD.status='APPROVED' OR (OLD.status='REQUESTED'
      AND request_status IN ('REJECTED','RETURNED','CANCELLED','EXPIRED'))) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Purchase return transition is not available' USING ERRCODE='23514';
END $$;
CREATE TRIGGER purchase_returns_guard BEFORE INSERT OR UPDATE OR DELETE ON purchase_returns
  FOR EACH ROW EXECUTE FUNCTION guard_purchase_return_write();
CREATE TRIGGER purchase_returns_no_truncate BEFORE TRUNCATE ON purchase_returns
  FOR EACH STATEMENT EXECUTE FUNCTION deny_payable_ledger_change();
CREATE TRIGGER purchase_return_items_no_truncate BEFORE TRUNCATE ON purchase_return_items
  FOR EACH STATEMENT EXECUTE FUNCTION deny_payable_ledger_change();

ALTER TABLE payable_ledger ADD CONSTRAINT payable_ledger_return_shape_ck CHECK(entry_type<>'RETURN_CREDIT' OR
  (amount_delta<0 AND supplier_invoice_id IS NOT NULL AND reference_type='purchase_return'));

-- At commit a dispatched return reconciles: every line has its physical evidence from the return's
-- inventory posting, and the offset equals its RETURN_CREDIT entries in the return's posting.
CREATE FUNCTION check_purchase_return() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE lines integer; evidenced integer; credited numeric; offsets numeric;
BEGIN
  IF NEW.status<>'DISPATCHED' THEN RETURN NULL; END IF;
  SELECT count(*),coalesce(sum(offset_amount),0) INTO lines,offsets FROM purchase_return_items
    WHERE company_id=NEW.company_id AND purchase_return_id=NEW.id;
  SELECT count(*) INTO evidenced FROM purchase_return_items i JOIN purchase_return_physical_evidence e
      ON e.company_id=i.company_id AND e.goods_receipt_item_id=i.goods_receipt_item_id
     AND e.source_document_id=i.purchase_return_id AND e.quantity_base=i.qty_base
     AND e.inventory_posting_id=NEW.inventory_posting_id
    WHERE i.company_id=NEW.company_id AND i.purchase_return_id=NEW.id;
  SELECT coalesce(-sum(amount_delta),0) INTO credited FROM payable_ledger WHERE company_id=NEW.company_id
    AND reference_type='purchase_return' AND reference_id=NEW.id AND entry_type='RETURN_CREDIT'
    AND posting_id IS NOT DISTINCT FROM NEW.payable_posting_id;
  IF lines=0 OR evidenced<>lines OR offsets<>NEW.offset_amount OR credited<>NEW.offset_amount
    OR (SELECT count(*) FROM payable_ledger WHERE company_id=NEW.company_id AND reference_type='purchase_return'
        AND reference_id=NEW.id)<>(SELECT count(*) FROM purchase_return_items WHERE company_id=NEW.company_id
        AND purchase_return_id=NEW.id AND offset_amount>0) THEN
    RAISE EXCEPTION 'Purchase return does not match its stock and payable effects' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER purchase_returns_reconcile AFTER INSERT OR UPDATE ON purchase_returns
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_purchase_return();
