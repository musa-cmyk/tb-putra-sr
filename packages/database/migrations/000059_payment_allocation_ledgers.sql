-- Source-only dependencies of CMD-04; no apply, seeding, credit authorization or posting endpoint.
CREATE TABLE sales_invoices (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL, document_no varchar(64) NOT NULL,
  status varchar(32) NOT NULL CHECK(status IN ('DRAFT','POSTED','LOCKED','VOID','REVERSED')),
  version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  posted_at timestamptz, posted_by uuid,
  cancelled_at timestamptz, cancelled_by uuid, cancel_reason_code_id uuid,
  sales_order_id uuid NOT NULL, customer_id uuid,
  invoice_date date NOT NULL, due_date date NOT NULL CHECK(due_date>=invoice_date),
  original_amount numeric(19,2) NOT NULL,
  paid_amount_cache numeric(19,2) NOT NULL DEFAULT 0,
  remaining_amount_cache numeric(19,2) NOT NULL,
  payment_status varchar(16) NOT NULL,
  tax_document_no varchar(64),
  UNIQUE(company_id,id), UNIQUE(company_id,branch_id,document_no),
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sales_order_id) REFERENCES sales_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,posted_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,cancelled_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,cancel_reason_code_id) REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX sales_invoices_customer_due_idx ON sales_invoices(customer_id,due_date);
CREATE INDEX sales_invoices_payment_due_idx ON sales_invoices(payment_status,due_date);
CREATE INDEX sales_invoices_order_idx ON sales_invoices(sales_order_id);
CREATE TABLE sales_invoice_items (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  line_no integer NOT NULL CHECK(line_no>0),created_at timestamptz NOT NULL DEFAULT now(),
  sales_invoice_id uuid NOT NULL,sales_order_item_id uuid NOT NULL,
  description varchar(240) NOT NULL,qty_base numeric(19,4) NOT NULL,
  unit_price numeric(19,2) NOT NULL,discount_amount numeric(19,2) NOT NULL,
  tax_amount numeric(19,2) NOT NULL,line_total numeric(19,2) NOT NULL,
  UNIQUE(company_id,id),UNIQUE(sales_invoice_id,line_no),
  FOREIGN KEY(company_id,sales_invoice_id) REFERENCES sales_invoices(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sales_order_item_id) REFERENCES sales_order_items(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX sales_invoice_items_invoice_idx ON sales_invoice_items(sales_invoice_id);
CREATE INDEX sales_invoice_items_order_item_idx ON sales_invoice_items(sales_order_item_id);

CREATE TABLE customer_deposit_ledger (
  id uuid PRIMARY KEY,company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  posting_id uuid NOT NULL,sequence_no integer NOT NULL CHECK(sequence_no>0),
  occurred_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),created_by uuid NOT NULL,
  customer_id uuid NOT NULL,payment_line_id uuid,
  entry_type varchar(24) NOT NULL CHECK(length(btrim(entry_type))>0),
  amount_delta numeric(19,2) NOT NULL CHECK(amount_delta<>0),
  reference_type varchar(48) NOT NULL CHECK(length(btrim(reference_type))>0),reference_id uuid NOT NULL,
  UNIQUE(company_id,id),UNIQUE(posting_id,sequence_no),
  FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,payment_line_id) REFERENCES payment_lines(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX customer_deposit_ledger_customer_time_idx ON customer_deposit_ledger(customer_id,occurred_at);
CREATE INDEX customer_deposit_ledger_reference_idx ON customer_deposit_ledger(reference_type,reference_id);

CREATE TABLE payment_allocations (
  -- Supporting surrogate key required by the locked receivable_ledger.payment_allocation_id UUID FK.
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),created_by uuid NOT NULL,
  payment_line_id uuid NOT NULL,sales_invoice_id uuid,customer_deposit_ledger_id uuid,
  amount numeric(19,2) NOT NULL CHECK(amount>0),allocated_at timestamptz NOT NULL,
  CHECK(num_nonnulls(sales_invoice_id,customer_deposit_ledger_id)=1),UNIQUE(company_id,id),
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,payment_line_id) REFERENCES payment_lines(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sales_invoice_id) REFERENCES sales_invoices(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,customer_deposit_ledger_id) REFERENCES customer_deposit_ledger(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX payment_allocations_invoice_idx ON payment_allocations(sales_invoice_id);
CREATE INDEX payment_allocations_line_idx ON payment_allocations(payment_line_id);

CREATE TABLE receivable_ledger (
  id uuid PRIMARY KEY,company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  posting_id uuid NOT NULL,sequence_no integer NOT NULL CHECK(sequence_no>0),
  occurred_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),created_by uuid NOT NULL,
  customer_id uuid NOT NULL,sales_invoice_id uuid,payment_allocation_id uuid,
  entry_type varchar(24) NOT NULL CHECK(length(btrim(entry_type))>0),
  amount_delta numeric(19,2) NOT NULL CHECK(amount_delta<>0),due_date date,
  reference_type varchar(48) NOT NULL CHECK(length(btrim(reference_type))>0),reference_id uuid NOT NULL,
  UNIQUE(company_id,id),UNIQUE(posting_id,sequence_no),
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sales_invoice_id) REFERENCES sales_invoices(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,payment_allocation_id) REFERENCES payment_allocations(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX receivable_ledger_customer_time_idx ON receivable_ledger(customer_id,occurred_at);
CREATE INDEX receivable_ledger_invoice_idx ON receivable_ledger(sales_invoice_id);
CREATE INDEX receivable_ledger_due_idx ON receivable_ledger(due_date);

CREATE FUNCTION guard_sales_invoice_identity() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE origin record;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Invoice history cannot be deleted' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' THEN
    IF (NEW.id,NEW.company_id,NEW.branch_id,NEW.document_no,NEW.created_at,NEW.created_by,NEW.sales_order_id)
      IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.branch_id,OLD.document_no,OLD.created_at,OLD.created_by,OLD.sales_order_id) THEN
      RAISE EXCEPTION 'Invoice identity is immutable' USING ERRCODE='23514';
    END IF;
    IF OLD.status<>'DRAFT' AND
      ((NEW.customer_id,NEW.invoice_date,NEW.due_date,NEW.original_amount,NEW.tax_document_no,NEW.posted_at,NEW.posted_by)
       IS DISTINCT FROM (OLD.customer_id,OLD.invoice_date,OLD.due_date,OLD.original_amount,OLD.tax_document_no,OLD.posted_at,OLD.posted_by)
       OR NEW.status='DRAFT') THEN
      RAISE EXCEPTION 'Posted invoice payload cannot be rewritten' USING ERRCODE='23514';
    END IF;
  END IF;
  SELECT branch_id,customer_id INTO origin FROM sales_orders
    WHERE company_id=NEW.company_id AND id=NEW.sales_order_id FOR SHARE NOWAIT;
  IF NOT FOUND OR origin.branch_id<>NEW.branch_id OR origin.customer_id IS DISTINCT FROM NEW.customer_id THEN
    RAISE EXCEPTION 'Invoice order binding mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_invoices_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_invoices
  FOR EACH ROW EXECUTE FUNCTION guard_sales_invoice_identity();
CREATE FUNCTION guard_sales_invoice_item() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target record;parent record;origin uuid;
BEGIN
  IF TG_OP='DELETE' THEN target:=OLD; ELSE target:=NEW; END IF;
  IF TG_OP='UPDATE' AND (NEW.id,NEW.company_id,NEW.sales_invoice_id,NEW.created_at)
    IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.sales_invoice_id,OLD.created_at) THEN
    RAISE EXCEPTION 'Invoice line identity is immutable' USING ERRCODE='23514';
  END IF;
  SELECT status,sales_order_id INTO parent FROM sales_invoices
    WHERE company_id=target.company_id AND id=target.sales_invoice_id FOR UPDATE NOWAIT;
  IF NOT FOUND OR parent.status<>'DRAFT' THEN
    RAISE EXCEPTION 'Posted invoice lines are immutable' USING ERRCODE='23514';
  END IF;
  IF TG_OP<>'DELETE' THEN
    SELECT sales_order_id INTO origin FROM sales_order_items
      WHERE company_id=NEW.company_id AND id=NEW.sales_order_item_id FOR SHARE NOWAIT;
    IF NOT FOUND OR origin<>parent.sales_order_id THEN
      RAISE EXCEPTION 'Invoice line order binding mismatch' USING ERRCODE='23514';
    END IF;
  END IF;
  UPDATE sales_invoices SET version_no=version_no+1,updated_at=clock_timestamp()
    WHERE company_id=target.company_id AND id=target.sales_invoice_id;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER sales_invoice_items_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_invoice_items
  FOR EACH ROW EXECUTE FUNCTION guard_sales_invoice_item();

CREATE FUNCTION guard_deposit_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE balance numeric;source_customer uuid;
BEGIN
  -- These aggregate guards rely on fresh statement snapshots after the row barrier.
  -- Reject an unsupported writer isolation mode; never change transaction settings here.
  IF current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'Deposit writer requires read committed isolation' USING ERRCODE='0A000';
  END IF;
  -- Shared per-customer writer barrier; do not infer authority from an exposure cache or client total.
  PERFORM 1 FROM customers WHERE company_id=NEW.company_id AND id=NEW.customer_id FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'Canonical deposit customer is required' USING ERRCODE='23514'; END IF;
  IF NEW.payment_line_id IS NOT NULL THEN
    SELECT r.customer_id INTO source_customer FROM payment_lines l JOIN payment_receipts r
      ON r.company_id=l.company_id AND r.id=l.payment_receipt_id
      WHERE l.company_id=NEW.company_id AND l.id=NEW.payment_line_id FOR SHARE OF l,r NOWAIT;
    IF NOT FOUND OR source_customer IS DISTINCT FROM NEW.customer_id THEN
      RAISE EXCEPTION 'Deposit payment customer mismatch' USING ERRCODE='23514';
    END IF;
  END IF;
  SELECT coalesce(sum(amount_delta),0) INTO balance FROM customer_deposit_ledger
    WHERE company_id=NEW.company_id AND customer_id=NEW.customer_id;
  IF balance+NEW.amount_delta<0 THEN
    RAISE EXCEPTION 'Deposit balance cannot become negative' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customer_deposit_ledger_insert_guard BEFORE INSERT ON customer_deposit_ledger
  FOR EACH ROW EXECUTE FUNCTION guard_deposit_insert();
CREATE FUNCTION guard_payment_allocation_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent record;target record;allocated numeric;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'Allocation writer requires read committed isolation' USING ERRCODE='0A000';
  END IF;
  SELECT l.amount,r.status,r.customer_id,r.branch_id,r.cash_session_id INTO parent
    FROM payment_lines l JOIN payment_receipts r ON r.company_id=l.company_id AND r.id=l.payment_receipt_id
    WHERE l.company_id=NEW.company_id AND l.id=NEW.payment_line_id FOR UPDATE OF l,r NOWAIT;
  IF NOT FOUND OR parent.status NOT IN ('VERIFIED','POSTED') THEN
    RAISE EXCEPTION 'Allocation requires the verified posting or posted receipt flow' USING ERRCODE='23514';
  END IF;
  PERFORM lock_payment_cash_session(NEW.company_id,parent.cash_session_id,parent.branch_id,parent.status<>'POSTED');
  SELECT coalesce(sum(amount),0) INTO allocated FROM payment_allocations
    WHERE company_id=NEW.company_id AND payment_line_id=NEW.payment_line_id;
  IF allocated+NEW.amount>parent.amount THEN
    RAISE EXCEPTION 'Allocations exceed payment line amount' USING ERRCODE='23514';
  END IF;
  IF NEW.sales_invoice_id IS NOT NULL THEN
    SELECT customer_id,status INTO target FROM sales_invoices
      WHERE company_id=NEW.company_id AND id=NEW.sales_invoice_id FOR SHARE NOWAIT;
    IF NOT FOUND OR target.customer_id IS DISTINCT FROM parent.customer_id OR target.status NOT IN ('POSTED','LOCKED') THEN
      RAISE EXCEPTION 'Allocation invoice customer/state mismatch' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.customer_deposit_ledger_id IS NOT NULL THEN
    SELECT customer_id,payment_line_id INTO target FROM customer_deposit_ledger
      WHERE company_id=NEW.company_id AND id=NEW.customer_deposit_ledger_id FOR SHARE NOWAIT;
    IF NOT FOUND OR target.customer_id IS DISTINCT FROM parent.customer_id OR
      (target.payment_line_id IS NOT NULL AND target.payment_line_id<>NEW.payment_line_id) THEN
      RAISE EXCEPTION 'Allocation deposit source/customer mismatch' USING ERRCODE='23514';
    END IF;
  END IF;
  UPDATE payment_receipts SET version_no=version_no+1,updated_at=clock_timestamp(),updated_by=NEW.created_by
    WHERE company_id=NEW.company_id AND id=(SELECT payment_receipt_id FROM payment_lines
      WHERE company_id=NEW.company_id AND id=NEW.payment_line_id);
  RETURN NEW;
END $$;
CREATE TRIGGER payment_allocations_insert_guard BEFORE INSERT ON payment_allocations
  FOR EACH ROW EXECUTE FUNCTION guard_payment_allocation_insert();
CREATE FUNCTION guard_receivable_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target record;
BEGIN
  PERFORM 1 FROM customers WHERE company_id=NEW.company_id AND id=NEW.customer_id FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'Canonical receivable customer is required' USING ERRCODE='23514'; END IF;
  IF NEW.sales_invoice_id IS NOT NULL THEN
    SELECT customer_id INTO target FROM sales_invoices
      WHERE company_id=NEW.company_id AND id=NEW.sales_invoice_id FOR SHARE NOWAIT;
    IF NOT FOUND OR target.customer_id IS DISTINCT FROM NEW.customer_id THEN
      RAISE EXCEPTION 'Receivable invoice customer mismatch' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.payment_allocation_id IS NOT NULL THEN
    SELECT sales_invoice_id INTO target FROM payment_allocations
      WHERE company_id=NEW.company_id AND id=NEW.payment_allocation_id FOR SHARE NOWAIT;
    IF NOT FOUND OR target.sales_invoice_id IS NULL OR target.sales_invoice_id IS DISTINCT FROM NEW.sales_invoice_id THEN
      RAISE EXCEPTION 'Receivable allocation invoice mismatch' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER receivable_ledger_insert_guard BEFORE INSERT ON receivable_ledger
  FOR EACH ROW EXECUTE FUNCTION guard_receivable_insert();
CREATE FUNCTION deny_settlement_history_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Settlement ledger/allocation history is append-only' USING ERRCODE='23514';
END $$;
CREATE TRIGGER receivable_ledger_immutable BEFORE UPDATE OR DELETE ON receivable_ledger
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER customer_deposit_ledger_immutable BEFORE UPDATE OR DELETE ON customer_deposit_ledger
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER payment_allocations_immutable BEFORE UPDATE OR DELETE ON payment_allocations
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER receivable_ledger_no_truncate BEFORE TRUNCATE ON receivable_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER customer_deposit_ledger_no_truncate BEFORE TRUNCATE ON customer_deposit_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER payment_allocations_no_truncate BEFORE TRUNCATE ON payment_allocations
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER sales_invoices_no_truncate BEFORE TRUNCATE ON sales_invoices
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER sales_invoice_items_no_truncate BEFORE TRUNCATE ON sales_invoice_items
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();
-- Entry type codes, invoice payment_status and settlement semantics intentionally have no invented catalog/default.
-- No invoice total=SUM(items) shortcut: discounts/tax/fees/rounding require canonical posting snapshots.
-- No allocated totals/cache are evidence of invoice outstanding or authority to post.
