-- DEP-02 (Owner 2026-12-06, deposit recommendation 2; BR-05.03/05.08): a customer pays an invoice
-- with deposit money. One application reduces the deposit (APPLY) and the receivable (DEPOSIT_APPLY)
-- by the same amount and moves the invoice caches like a payment; it can be combined with cash or
-- transfer for the rest. Never more than what is owed or what is in the deposit.

INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000955','finance.deposit.apply','finance','deposit.apply','Bayar faktur pelanggan memakai deposit',true)
ON CONFLICT(code) DO NOTHING;

CREATE TABLE customer_deposit_applications (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  sales_invoice_id uuid NOT NULL,
  amount numeric(19,2) NOT NULL CHECK(amount>0),
  invoice_remaining_before numeric(19,2) NOT NULL CHECK(invoice_remaining_before>=amount),
  deposit_posting_id uuid NOT NULL,
  receivable_posting_id uuid NOT NULL,
  applied_at timestamptz NOT NULL,
  applied_by uuid NOT NULL,
  apply_txid bigint NOT NULL DEFAULT txid_current(),
  UNIQUE(company_id,id),
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sales_invoice_id) REFERENCES sales_invoices(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,applied_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX customer_deposit_applications_invoice_idx ON customer_deposit_applications(sales_invoice_id);
CREATE INDEX customer_deposit_applications_customer_idx ON customer_deposit_applications(customer_id,applied_at);
CREATE TRIGGER customer_deposit_applications_immutable BEFORE UPDATE OR DELETE ON customer_deposit_applications
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER customer_deposit_applications_no_truncate BEFORE TRUNCATE ON customer_deposit_applications
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- At commit: one APPLY of -amount, one DEPOSIT_APPLY of -amount on the invoice, and the invoice
-- caches agree with its receivable ledger.
CREATE FUNCTION check_customer_deposit_application() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE inv record; balance numeric;
BEGIN
  SELECT customer_id,paid_amount_cache,remaining_amount_cache,original_amount INTO inv FROM sales_invoices
    WHERE company_id=NEW.company_id AND id=NEW.sales_invoice_id;
  SELECT coalesce(sum(amount_delta),0) INTO balance FROM receivable_ledger
    WHERE company_id=NEW.company_id AND sales_invoice_id=NEW.sales_invoice_id;
  IF NEW.apply_txid<>txid_current() OR inv.customer_id IS DISTINCT FROM NEW.customer_id
    OR (SELECT count(*) FROM customer_deposit_ledger WHERE company_id=NEW.company_id AND posting_id=NEW.deposit_posting_id)<>1
    OR NOT EXISTS(SELECT 1 FROM customer_deposit_ledger WHERE company_id=NEW.company_id AND posting_id=NEW.deposit_posting_id
      AND entry_type='APPLY' AND amount_delta=-NEW.amount AND customer_id=NEW.customer_id
      AND reference_type='customer_deposit_application' AND reference_id=NEW.id)
    OR (SELECT count(*) FROM receivable_ledger WHERE company_id=NEW.company_id AND posting_id=NEW.receivable_posting_id)<>1
    OR NOT EXISTS(SELECT 1 FROM receivable_ledger WHERE company_id=NEW.company_id AND posting_id=NEW.receivable_posting_id
      AND entry_type='DEPOSIT_APPLY' AND amount_delta=-NEW.amount AND sales_invoice_id=NEW.sales_invoice_id
      AND reference_type='customer_deposit_application' AND reference_id=NEW.id)
    OR inv.remaining_amount_cache<>balance OR inv.paid_amount_cache+inv.remaining_amount_cache<>inv.original_amount THEN
    RAISE EXCEPTION 'Deposit application does not match its deposit, receivable and invoice' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER customer_deposit_applications_reconcile AFTER INSERT ON customer_deposit_applications
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_customer_deposit_application();
-- An APPLY entry belongs to exactly one application.
CREATE OR REPLACE FUNCTION check_customer_deposit_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.entry_type='TOPUP' AND NOT EXISTS(SELECT 1 FROM customer_deposit_topups t WHERE t.company_id=NEW.company_id
      AND t.id=NEW.reference_id AND t.deposit_posting_id=NEW.posting_id) THEN
    RAISE EXCEPTION 'A deposit top-up entry needs its top-up record' USING ERRCODE='23514';
  END IF;
  IF NEW.entry_type='APPLY' AND NEW.payment_line_id IS NULL AND NOT EXISTS(SELECT 1 FROM customer_deposit_applications a
      WHERE a.company_id=NEW.company_id AND a.id=NEW.reference_id AND a.deposit_posting_id=NEW.posting_id) THEN
    RAISE EXCEPTION 'A deposit application entry needs its application record' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
