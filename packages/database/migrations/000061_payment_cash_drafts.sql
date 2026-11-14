-- Source only. No SQL apply, grant, backfill or activation.
CREATE TABLE payment_cash_drafts (
  company_id uuid NOT NULL REFERENCES companies(id),payment_receipt_id uuid NOT NULL,
  payment_line_id uuid NOT NULL,sales_invoice_id uuid NOT NULL,
  invoice_version_no integer NOT NULL CHECK(invoice_version_no>0),
  receipt_version_no integer NOT NULL CHECK(receipt_version_no>0),
  method_code varchar(32) NOT NULL,method_name varchar(96) NOT NULL,
  method_version integer NOT NULL CHECK(method_version>0),context_id uuid NOT NULL,
  context_version integer NOT NULL CHECK(context_version>0),
  amount numeric(19,2) NOT NULL CHECK(amount>0),tendered_amount numeric(19,2) NOT NULL CHECK(tendered_amount>0),
  change_amount numeric(19,2) NOT NULL CHECK(change_amount>=0 AND tendered_amount-change_amount=amount),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),created_by uuid NOT NULL,
  PRIMARY KEY(company_id,payment_receipt_id),UNIQUE(company_id,payment_line_id),
  FOREIGN KEY(company_id,payment_receipt_id) REFERENCES payment_receipts(company_id,id),
  FOREIGN KEY(company_id,payment_line_id) REFERENCES payment_lines(company_id,id),
  FOREIGN KEY(company_id,sales_invoice_id) REFERENCES sales_invoices(company_id,id),
  FOREIGN KEY(company_id,context_id) REFERENCES payment_method_contexts(company_id,id),
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id)
);
CREATE FUNCTION guard_payment_cash_draft() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent record;target record;line record;
BEGIN
  SELECT * INTO parent FROM payment_receipts WHERE company_id=NEW.company_id AND id=NEW.payment_receipt_id FOR UPDATE NOWAIT;
  SELECT * INTO target FROM sales_invoices WHERE company_id=NEW.company_id AND id=NEW.sales_invoice_id FOR SHARE NOWAIT;
  SELECT * INTO line FROM payment_lines WHERE company_id=NEW.company_id AND id=NEW.payment_line_id FOR SHARE NOWAIT;
  IF parent.status IS DISTINCT FROM 'DRAFT' OR target.status NOT IN ('POSTED','LOCKED')
     OR parent.customer_id IS NULL OR parent.customer_id IS DISTINCT FROM target.customer_id
     OR parent.branch_id IS DISTINCT FROM target.branch_id OR parent.version_no IS DISTINCT FROM NEW.receipt_version_no
     OR target.version_no IS DISTINCT FROM NEW.invoice_version_no
     OR line.payment_receipt_id IS DISTINCT FROM parent.id OR line.amount IS DISTINCT FROM NEW.amount
     OR parent.total_amount IS DISTINCT FROM NEW.amount OR line.settlement_status IS DISTINCT FROM 'UNSETTLED'
     OR (SELECT count(*) FROM payment_lines WHERE company_id=NEW.company_id AND payment_receipt_id=parent.id)<>1 THEN
    RAISE EXCEPTION 'Cash draft source binding mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_cash_drafts_guard BEFORE INSERT ON payment_cash_drafts
  FOR EACH ROW EXECUTE FUNCTION guard_payment_cash_draft();
CREATE TRIGGER payment_cash_drafts_immutable BEFORE UPDATE OR DELETE ON payment_cash_drafts
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER payment_cash_drafts_no_truncate BEFORE TRUNCATE ON payment_cash_drafts
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();
CREATE FUNCTION check_payment_cash_draft_posting() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE draft record;
BEGIN
  SELECT * INTO draft FROM payment_cash_drafts WHERE company_id=NEW.company_id AND payment_receipt_id=NEW.payment_receipt_id;
  IF NOT FOUND OR (SELECT count(*) FROM payment_cash_tenders WHERE company_id=NEW.company_id AND posting_id=NEW.id)<>1
     OR NOT EXISTS(SELECT 1 FROM payment_cash_tenders t WHERE t.company_id=NEW.company_id AND t.posting_id=NEW.id
       AND t.payment_line_id=draft.payment_line_id AND t.amount=draft.amount AND t.tendered_amount=draft.tendered_amount
       AND t.change_amount=draft.change_amount AND t.method_version=draft.method_version
       AND t.context_id=draft.context_id AND t.context_version=draft.context_version)
     OR (SELECT count(*) FROM payment_allocations WHERE company_id=NEW.company_id AND payment_line_id=draft.payment_line_id)<>1
     OR NOT EXISTS(SELECT 1 FROM payment_allocations a WHERE a.company_id=NEW.company_id AND a.payment_line_id=draft.payment_line_id
       AND a.sales_invoice_id=draft.sales_invoice_id AND a.amount=draft.amount AND a.customer_deposit_ledger_id IS NULL) THEN
    RAISE EXCEPTION 'Cash posting must match immutable draft intent' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER payment_cash_draft_posting_bound AFTER INSERT ON payment_postings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_payment_cash_draft_posting();
