-- PAY-NC-01b (Owner decisions 2026-11-22: NC-01 "kasir langsung lunas"; Lock API PAY-02 create,
-- PAY-05 post; BR-05.01/05.03/05.11). A cashier records a bank-transfer or static-QRIS payment for
-- one posted invoice with the transfer/notification reference and posts it directly. Non-cash money
-- never touches a drawer: no cash session, no cash movement. Additive only: two witness tables,
-- their guards, and the posted-receipt witness rule extended to accept the non-cash posting.

-- Immutable draft intent, written with the DRAFT receipt (like payment_cash_drafts for cash).
CREATE TABLE payment_noncash_drafts (
  company_id uuid NOT NULL REFERENCES companies(id),
  payment_receipt_id uuid NOT NULL,
  payment_line_id uuid NOT NULL,
  sales_invoice_id uuid NOT NULL,
  invoice_version_no integer NOT NULL CHECK(invoice_version_no>0),
  receipt_version_no integer NOT NULL CHECK(receipt_version_no>0),
  counter_id uuid NOT NULL,
  payment_method_id uuid NOT NULL,
  method_type varchar(24) NOT NULL CHECK(method_type IN ('BANK_TRANSFER','QRIS')),
  method_version integer NOT NULL CHECK(method_version>0),
  context_id uuid NOT NULL,
  context_version integer NOT NULL CHECK(context_version>0),
  bank_id uuid,
  amount numeric(19,2) NOT NULL CHECK(amount>0),
  reference_no varchar(160) NOT NULL CHECK(length(btrim(reference_no))>0),
  -- Normalized reference (no spaces, upper case): one reference pays once per method.
  reference_key varchar(160) NOT NULL CHECK(reference_key ~ '^[^\s]+$' AND reference_key=upper(reference_key)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by uuid NOT NULL,
  PRIMARY KEY(company_id,payment_receipt_id), UNIQUE(company_id,payment_line_id),
  CHECK((method_type='BANK_TRANSFER')=(bank_id IS NOT NULL)),
  FOREIGN KEY(company_id,payment_receipt_id) REFERENCES payment_receipts(company_id,id),
  FOREIGN KEY(company_id,payment_line_id) REFERENCES payment_lines(company_id,id),
  FOREIGN KEY(company_id,sales_invoice_id) REFERENCES sales_invoices(company_id,id),
  FOREIGN KEY(company_id,counter_id) REFERENCES counters(company_id,id),
  FOREIGN KEY(company_id,payment_method_id) REFERENCES payment_methods(company_id,id),
  FOREIGN KEY(company_id,context_id) REFERENCES payment_method_contexts(company_id,id),
  FOREIGN KEY(company_id,bank_id) REFERENCES banks(company_id,id),
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id)
);
CREATE INDEX payment_noncash_drafts_reference_idx ON payment_noncash_drafts(company_id,payment_method_id,reference_key);

CREATE FUNCTION guard_payment_noncash_draft() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent record;target record;line record;method record;
BEGIN
  SELECT * INTO parent FROM payment_receipts WHERE company_id=NEW.company_id AND id=NEW.payment_receipt_id FOR UPDATE NOWAIT;
  SELECT * INTO target FROM sales_invoices WHERE company_id=NEW.company_id AND id=NEW.sales_invoice_id FOR SHARE NOWAIT;
  SELECT * INTO line FROM payment_lines WHERE company_id=NEW.company_id AND id=NEW.payment_line_id FOR SHARE NOWAIT;
  SELECT method_type,version_no,active,deleted_at INTO method FROM payment_methods
    WHERE company_id=NEW.company_id AND id=NEW.payment_method_id FOR SHARE NOWAIT;
  IF parent.status IS DISTINCT FROM 'DRAFT' OR parent.cash_session_id IS NOT NULL
     OR target.status NOT IN ('POSTED','LOCKED')
     OR parent.customer_id IS NULL OR parent.customer_id IS DISTINCT FROM target.customer_id
     OR parent.branch_id IS DISTINCT FROM target.branch_id OR parent.version_no IS DISTINCT FROM NEW.receipt_version_no
     OR target.version_no IS DISTINCT FROM NEW.invoice_version_no
     OR line.payment_receipt_id IS DISTINCT FROM parent.id OR line.amount IS DISTINCT FROM NEW.amount
     OR line.payment_method_id IS DISTINCT FROM NEW.payment_method_id OR line.bank_id IS DISTINCT FROM NEW.bank_id
     OR line.reference_no IS DISTINCT FROM NEW.reference_no
     OR parent.total_amount IS DISTINCT FROM NEW.amount OR line.settlement_status IS DISTINCT FROM 'UNSETTLED'
     OR (SELECT count(*) FROM payment_lines WHERE company_id=NEW.company_id AND payment_receipt_id=parent.id)<>1
     OR method.method_type IS DISTINCT FROM NEW.method_type OR method.version_no IS DISTINCT FROM NEW.method_version
     OR NOT method.active OR method.deleted_at IS NOT NULL
     OR EXISTS(SELECT 1 FROM payment_cash_drafts c WHERE c.company_id=NEW.company_id AND c.payment_receipt_id=NEW.payment_receipt_id) THEN
    RAISE EXCEPTION 'Non-cash draft source binding mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_noncash_drafts_guard BEFORE INSERT ON payment_noncash_drafts
  FOR EACH ROW EXECUTE FUNCTION guard_payment_noncash_draft();
CREATE TRIGGER payment_noncash_drafts_immutable BEFORE UPDATE OR DELETE ON payment_noncash_drafts
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER payment_noncash_drafts_no_truncate BEFORE TRUNCATE ON payment_noncash_drafts
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- Posting witness. A posted reference is unique per method forever (a later reversal keeps it).
CREATE TABLE payment_noncash_postings (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  payment_receipt_id uuid NOT NULL,
  payment_method_id uuid NOT NULL,
  reference_key varchar(160) NOT NULL,
  posted_at timestamptz NOT NULL,
  posted_by uuid NOT NULL,
  UNIQUE(company_id,id), UNIQUE(company_id,payment_receipt_id),
  UNIQUE(company_id,payment_method_id,reference_key),
  FOREIGN KEY(company_id,payment_receipt_id) REFERENCES payment_noncash_drafts(company_id,payment_receipt_id),
  FOREIGN KEY(company_id,payment_method_id) REFERENCES payment_methods(company_id,id),
  FOREIGN KEY(company_id,posted_by) REFERENCES users(company_id,id)
);
CREATE TRIGGER payment_noncash_postings_immutable BEFORE UPDATE OR DELETE ON payment_noncash_postings
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER payment_noncash_postings_no_truncate BEFORE TRUNCATE ON payment_noncash_postings
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- At commit a non-cash posting must match its draft intent exactly, the method must still be
-- enabled at that counter, money must be allocated to the invoice through PAYMENT receivable
-- entries of this posting, no drawer may be touched, and the invoice caches must reconcile.
CREATE FUNCTION check_noncash_payment_posting() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE draft record;receipt record;line record;inv record;
BEGIN
  SELECT * INTO draft FROM payment_noncash_drafts WHERE company_id=NEW.company_id AND payment_receipt_id=NEW.payment_receipt_id;
  SELECT * INTO receipt FROM payment_receipts WHERE company_id=NEW.company_id AND id=NEW.payment_receipt_id;
  SELECT * INTO line FROM payment_lines WHERE company_id=NEW.company_id AND id=draft.payment_line_id;
  SELECT * INTO inv FROM sales_invoices WHERE company_id=NEW.company_id AND id=draft.sales_invoice_id;
  IF draft.payment_receipt_id IS NULL OR receipt.status<>'POSTED' OR receipt.cash_session_id IS NOT NULL
     OR receipt.posted_at IS DISTINCT FROM NEW.posted_at OR receipt.posted_by IS DISTINCT FROM NEW.posted_by
     OR receipt.unallocated_amount_cache<>0 OR receipt.total_amount<>draft.amount
     OR NEW.payment_method_id<>draft.payment_method_id OR NEW.reference_key<>draft.reference_key
     OR line.settlement_status<>'SETTLED' OR line.amount<>draft.amount
     OR (SELECT count(*) FROM payment_lines WHERE company_id=NEW.company_id AND payment_receipt_id=receipt.id)<>1
     OR NOT EXISTS(SELECT 1 FROM payment_methods m JOIN payment_method_contexts c
         ON c.company_id=m.company_id AND c.payment_method_id=m.id
         WHERE m.company_id=NEW.company_id AND m.id=draft.payment_method_id AND m.method_type=draft.method_type
           AND m.version_no=draft.method_version AND m.active AND m.deleted_at IS NULL
           AND c.id=draft.context_id AND c.version_no=draft.context_version AND c.active AND c.direct_post_enabled
           AND c.branch_id=receipt.branch_id AND c.counter_id=draft.counter_id
           AND c.effective_from<=NEW.posted_at AND (c.effective_to IS NULL OR c.effective_to>NEW.posted_at))
     OR (draft.bank_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM banks b WHERE b.company_id=NEW.company_id
         AND b.id=draft.bank_id AND b.active AND b.deleted_at IS NULL
         AND (b.branch_id IS NULL OR b.branch_id=receipt.branch_id)))
     OR (SELECT count(*) FROM payment_allocations WHERE company_id=NEW.company_id AND payment_line_id=line.id)<>1
     OR NOT EXISTS(SELECT 1 FROM payment_allocations a WHERE a.company_id=NEW.company_id AND a.payment_line_id=line.id
         AND a.sales_invoice_id=draft.sales_invoice_id AND a.amount=draft.amount AND a.customer_deposit_ledger_id IS NULL
         AND (SELECT sum(-ar.amount_delta) FROM receivable_ledger ar WHERE ar.company_id=a.company_id
              AND ar.payment_allocation_id=a.id AND ar.posting_id=NEW.id AND ar.sales_invoice_id=a.sales_invoice_id
              AND ar.customer_id=receipt.customer_id AND ar.entry_type='PAYMENT'
              AND ar.reference_type='payment_receipt' AND ar.reference_id=receipt.id)=a.amount)
     OR (SELECT count(*) FROM receivable_ledger WHERE company_id=NEW.company_id AND posting_id=NEW.id)<>1
     OR EXISTS(SELECT 1 FROM cash_movements WHERE company_id=NEW.company_id AND reference_type='payment_receipt' AND reference_id=receipt.id)
     OR EXISTS(SELECT 1 FROM payment_postings WHERE company_id=NEW.company_id AND payment_receipt_id=receipt.id)
     OR inv.remaining_amount_cache IS DISTINCT FROM (SELECT sum(amount_delta) FROM receivable_ledger
         WHERE company_id=inv.company_id AND sales_invoice_id=inv.id)
     OR inv.paid_amount_cache+inv.remaining_amount_cache IS DISTINCT FROM inv.original_amount
     OR inv.remaining_amount_cache<0 THEN
    RAISE EXCEPTION 'Non-cash posting must match its draft, counter method, allocation and receivable' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER payment_noncash_postings_complete AFTER INSERT ON payment_noncash_postings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_noncash_payment_posting();

-- A POSTED receipt needs its canonical posting: the cash posting or, now, the non-cash posting.
CREATE OR REPLACE FUNCTION require_payment_posting_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM payment_postings WHERE company_id=NEW.company_id AND payment_receipt_id=NEW.id)
     AND NOT EXISTS(SELECT 1 FROM payment_noncash_postings WHERE company_id=NEW.company_id AND payment_receipt_id=NEW.id) THEN
    RAISE EXCEPTION 'Posted receipt requires its canonical posting' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
