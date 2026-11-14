-- SOURCE ONLY: no apply, seed, GRANT, activation or runtime verification.
CREATE TABLE payment_method_contexts (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id),
  payment_method_id uuid NOT NULL, branch_id uuid NOT NULL, counter_id uuid NOT NULL,
  version_no integer NOT NULL CHECK(version_no>0),
  active boolean NOT NULL DEFAULT false, direct_post_enabled boolean NOT NULL DEFAULT false,
  effective_from timestamptz NOT NULL, effective_to timestamptz,
  CHECK(effective_to IS NULL OR effective_to>effective_from),
  UNIQUE(company_id,id),
  FOREIGN KEY(company_id,payment_method_id) REFERENCES payment_methods(company_id,id),
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id),
  FOREIGN KEY(company_id,counter_id) REFERENCES counters(company_id,id)
);
CREATE INDEX payment_method_context_lookup ON payment_method_contexts(company_id,payment_method_id,branch_id,counter_id);

CREATE TABLE payment_postings (
  id uuid PRIMARY KEY,company_id uuid NOT NULL REFERENCES companies(id),
  payment_receipt_id uuid NOT NULL, cash_session_id uuid NOT NULL,
  posted_at timestamptz NOT NULL, posted_by uuid NOT NULL,
  UNIQUE(company_id,id), UNIQUE(company_id,payment_receipt_id),
  FOREIGN KEY(company_id,payment_receipt_id) REFERENCES payment_receipts(company_id,id),
  FOREIGN KEY(company_id,cash_session_id) REFERENCES cash_sessions(company_id,id),
  FOREIGN KEY(company_id,posted_by) REFERENCES users(company_id,id)
);
CREATE TABLE payment_cash_tenders (
  id uuid PRIMARY KEY,company_id uuid NOT NULL REFERENCES companies(id),
  posting_id uuid NOT NULL,payment_line_id uuid NOT NULL,
  method_version integer NOT NULL CHECK(method_version>0),
  context_id uuid NOT NULL,context_version integer NOT NULL CHECK(context_version>0),
  amount numeric(19,2) NOT NULL CHECK(amount>0),
  tendered_amount numeric(19,2) NOT NULL CHECK(tendered_amount>0),
  change_amount numeric(19,2) NOT NULL CHECK(change_amount>=0),
  CHECK(tendered_amount-change_amount=amount),
  UNIQUE(company_id,payment_line_id),
  FOREIGN KEY(company_id,posting_id) REFERENCES payment_postings(company_id,id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY(company_id,payment_line_id) REFERENCES payment_lines(company_id,id),
  FOREIGN KEY(company_id,context_id) REFERENCES payment_method_contexts(company_id,id)
);
CREATE FUNCTION check_cash_payment_posting() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE posting record;receipt record;cash record;line record;in_total numeric;out_total numeric;
BEGIN
  IF TG_TABLE_NAME='payment_cash_tenders' THEN
    SELECT * INTO posting FROM payment_postings WHERE company_id=NEW.company_id AND id=NEW.posting_id;
  ELSE
    SELECT * INTO posting FROM payment_postings WHERE id=NEW.id;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'Posting snapshot parent missing' USING ERRCODE='23514'; END IF;
  SELECT * INTO receipt FROM payment_receipts WHERE company_id=posting.company_id AND id=posting.payment_receipt_id;
  SELECT * INTO cash FROM cash_sessions WHERE company_id=posting.company_id AND id=posting.cash_session_id;
  IF cash.status<>'OPEN' OR receipt.status<>'POSTED' OR receipt.cash_session_id IS DISTINCT FROM posting.cash_session_id
     OR receipt.branch_id IS DISTINCT FROM cash.branch_id OR receipt.posted_by IS DISTINCT FROM posting.posted_by
     OR receipt.posted_at IS DISTINCT FROM posting.posted_at OR receipt.unallocated_amount_cache<>0 THEN
    RAISE EXCEPTION 'Cash posting header mismatch' USING ERRCODE='23514';
  END IF;
  IF (SELECT count(*) FROM payment_cash_tenders WHERE company_id=posting.company_id AND posting_id=posting.id)
     <> (SELECT count(*) FROM payment_lines WHERE company_id=posting.company_id AND payment_receipt_id=receipt.id) THEN
    RAISE EXCEPTION 'Complete cash tender snapshot required' USING ERRCODE='23514';
  END IF;
  FOR line IN SELECT l.*,t.amount AS snapshot_amount,t.tendered_amount,t.change_amount,
      t.method_version,t.context_id,t.context_version,t.posting_id AS tender_posting_id
    FROM payment_lines l LEFT JOIN payment_cash_tenders t ON t.company_id=l.company_id AND t.payment_line_id=l.id
    WHERE l.company_id=posting.company_id AND l.payment_receipt_id=receipt.id LOOP
    IF line.snapshot_amount IS DISTINCT FROM line.amount OR line.tender_posting_id IS DISTINCT FROM posting.id OR line.settlement_status<>'SETTLED'
       OR NOT EXISTS(SELECT 1 FROM payment_methods m JOIN payment_method_contexts c
         ON c.company_id=m.company_id AND c.payment_method_id=m.id
         WHERE m.company_id=posting.company_id AND m.id=line.payment_method_id AND m.method_type='CASH'
           AND m.version_no=line.method_version AND m.active AND m.deleted_at IS NULL
           AND c.id=line.context_id AND c.version_no=line.context_version AND c.active AND c.direct_post_enabled
           AND c.branch_id=cash.branch_id AND c.counter_id=cash.counter_id
           AND c.effective_from<=posting.posted_at AND (c.effective_to IS NULL OR c.effective_to>posting.posted_at))
       OR (SELECT sum(amount) FROM payment_allocations WHERE company_id=posting.company_id AND payment_line_id=line.id)
          IS DISTINCT FROM line.amount THEN
      RAISE EXCEPTION 'Cash tender/method/allocation mismatch' USING ERRCODE='23514';
    END IF;
  END LOOP;
  SELECT sum(tendered_amount),sum(change_amount) INTO in_total,out_total
    FROM payment_cash_tenders WHERE company_id=posting.company_id AND posting_id=posting.id;
  IF (SELECT coalesce(sum(amount_delta),0) FROM cash_movements WHERE company_id=posting.company_id
       AND posting_id=posting.id AND movement_type='PAYMENT_RECEIPT' AND amount_delta>0) IS DISTINCT FROM in_total
     OR (SELECT -coalesce(sum(amount_delta),0) FROM cash_movements WHERE company_id=posting.company_id
       AND posting_id=posting.id AND movement_type='PAYMENT_CHANGE' AND amount_delta<0) IS DISTINCT FROM out_total
     OR EXISTS(SELECT 1 FROM cash_movements WHERE company_id=posting.company_id AND posting_id=posting.id
       AND (cash_session_id<>posting.cash_session_id OR reference_type<>'payment_receipt' OR reference_id<>receipt.id
            OR created_by<>posting.posted_by OR occurred_at<>posting.posted_at
            OR NOT ((movement_type='PAYMENT_RECEIPT' AND amount_delta>0) OR (movement_type='PAYMENT_CHANGE' AND amount_delta<0))))
     OR in_total-out_total IS DISTINCT FROM receipt.total_amount
     OR (SELECT coalesce(sum(amount_delta),0) FROM cash_movements
         WHERE company_id=posting.company_id AND posting_id=posting.id AND cash_session_id=posting.cash_session_id
           AND reference_type='payment_receipt' AND reference_id=receipt.id)
        IS DISTINCT FROM receipt.total_amount THEN
    RAISE EXCEPTION 'Cash ledger net mismatch' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM payment_allocations a JOIN payment_lines l
     ON l.company_id=a.company_id AND l.id=a.payment_line_id
     WHERE l.company_id=posting.company_id AND l.payment_receipt_id=receipt.id
       AND (a.sales_invoice_id IS NULL OR
         (SELECT sum(-ar.amount_delta) FROM receivable_ledger ar
          WHERE ar.company_id=a.company_id AND ar.payment_allocation_id=a.id AND ar.posting_id=posting.id
            AND ar.sales_invoice_id=a.sales_invoice_id AND ar.customer_id=receipt.customer_id
            AND ar.reference_type='payment_receipt' AND ar.reference_id=receipt.id AND ar.entry_type='PAYMENT')
         IS DISTINCT FROM a.amount)) THEN
    RAISE EXCEPTION 'Payment allocation AR mismatch' USING ERRCODE='23514';
  END IF;
  IF (SELECT count(*) FROM receivable_ledger WHERE company_id=posting.company_id AND posting_id=posting.id)
     <> (SELECT count(*) FROM payment_allocations a JOIN payment_lines l ON l.company_id=a.company_id AND l.id=a.payment_line_id
         WHERE l.company_id=posting.company_id AND l.payment_receipt_id=receipt.id) THEN
    RAISE EXCEPTION 'Unexpected AR posting entries' USING ERRCODE='23514';
  END IF;
  IF cash.expected_amount_cache IS DISTINCT FROM cash.opening_amount+
      (SELECT coalesce(sum(amount_delta),0) FROM cash_movements WHERE company_id=posting.company_id AND cash_session_id=cash.id)
     OR EXISTS(SELECT 1 FROM sales_invoices i WHERE i.company_id=posting.company_id AND i.id IN
       (SELECT a.sales_invoice_id FROM payment_allocations a JOIN payment_lines l ON l.company_id=a.company_id AND l.id=a.payment_line_id
        WHERE l.company_id=posting.company_id AND l.payment_receipt_id=receipt.id)
       AND (i.remaining_amount_cache IS DISTINCT FROM
         (SELECT sum(ar.amount_delta) FROM receivable_ledger ar WHERE ar.company_id=i.company_id AND ar.sales_invoice_id=i.id)
         OR i.paid_amount_cache+i.remaining_amount_cache IS DISTINCT FROM i.original_amount)) THEN
    RAISE EXCEPTION 'Payment ledger cache mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER payment_postings_complete AFTER INSERT ON payment_postings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_cash_payment_posting();
CREATE CONSTRAINT TRIGGER payment_cash_tenders_complete AFTER INSERT ON payment_cash_tenders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_cash_payment_posting();
CREATE TRIGGER payment_postings_immutable BEFORE UPDATE OR DELETE ON payment_postings
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER payment_cash_tenders_immutable BEFORE UPDATE OR DELETE ON payment_cash_tenders
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER payment_postings_no_truncate BEFORE TRUNCATE ON payment_postings
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER payment_cash_tenders_no_truncate BEFORE TRUNCATE ON payment_cash_tenders
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- Preserve parent checks; all AR inserts share fresh customer/invoice barriers.
CREATE OR REPLACE FUNCTION guard_receivable_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target record;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'Receivable writer requires read committed isolation' USING ERRCODE='0A000';
  END IF;
  PERFORM 1 FROM customers WHERE company_id=NEW.company_id AND id=NEW.customer_id FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'Canonical receivable customer is required' USING ERRCODE='23514'; END IF;
  IF NEW.sales_invoice_id IS NOT NULL THEN
    SELECT customer_id INTO target FROM sales_invoices
      WHERE company_id=NEW.company_id AND id=NEW.sales_invoice_id FOR UPDATE NOWAIT;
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

-- A status-only update must never create an apparently posted receipt without its posting.
CREATE FUNCTION require_payment_posting_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM payment_postings WHERE company_id=NEW.company_id AND payment_receipt_id=NEW.id) THEN
    RAISE EXCEPTION 'Posted receipt requires its canonical posting' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER payment_receipts_posting_required AFTER INSERT OR UPDATE ON payment_receipts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status='POSTED')
  EXECUTE FUNCTION require_payment_posting_receipt();
