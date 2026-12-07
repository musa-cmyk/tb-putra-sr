-- DEP-04 (Owner 2026-12-06, deposit recommendation 4): when a sales return is settled, the money
-- going back to the customer may stay as the customer's deposit instead of cash or transfer. The
-- customer chooses; the cashier settles it once (return.sales.settle) with no drawer and no extra
-- approval, since the money stays with the store. The settlement records refund_method DEPOSIT and
-- one RETURN_REFUND deposit entry of the refund amount, checked at commit.

ALTER TABLE sales_return_settlements ADD COLUMN deposit_posting_id uuid;
ALTER TABLE sales_return_settlements DROP CONSTRAINT sales_return_settlements_refund_route;
ALTER TABLE sales_return_settlements ADD CONSTRAINT sales_return_settlements_refund_route CHECK(
  (refund_amount=0 AND refund_method IS NULL AND cash_session_id IS NULL AND cash_posting_id IS NULL
    AND refund_transfer_id IS NULL AND deposit_posting_id IS NULL)
  OR (refund_amount>0 AND coalesce(refund_method,'CASH')='CASH' AND cash_session_id IS NOT NULL
    AND cash_posting_id IS NOT NULL AND refund_transfer_id IS NULL AND deposit_posting_id IS NULL)
  OR (refund_amount>0 AND refund_method='TRANSFER' AND cash_session_id IS NULL AND cash_posting_id IS NULL
    AND refund_transfer_id IS NOT NULL AND deposit_posting_id IS NULL)
  OR (refund_amount>0 AND refund_method='DEPOSIT' AND cash_session_id IS NULL AND cash_posting_id IS NULL
    AND refund_transfer_id IS NULL AND deposit_posting_id IS NOT NULL));
CREATE UNIQUE INDEX sales_return_settlements_deposit_uq ON sales_return_settlements(company_id,deposit_posting_id)
  WHERE deposit_posting_id IS NOT NULL;

CREATE OR REPLACE FUNCTION check_sales_return_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h sales_returns%ROWTYPE; inv sales_invoices%ROWTYPE; s cash_sessions%ROWTYPE; balance numeric;
BEGIN
  SELECT * INTO h FROM sales_returns WHERE company_id=NEW.company_id AND id=NEW.sales_return_id;
  SELECT * INTO inv FROM sales_invoices WHERE company_id=NEW.company_id AND id=NEW.sales_invoice_id;
  SELECT coalesce(sum(amount_delta),0) INTO balance FROM receivable_ledger
    WHERE company_id=NEW.company_id AND sales_invoice_id=NEW.sales_invoice_id;
  IF h.status<>'SETTLED' OR h.version_no<>NEW.return_version_after OR h.sales_invoice_id<>NEW.sales_invoice_id
    OR h.return_value<>NEW.return_value OR inv.status NOT IN ('POSTED','LOCKED')
    OR EXISTS(SELECT 1 FROM sales_return_items x WHERE x.company_id=h.company_id AND x.sales_return_id=h.id
      AND x.received_qty_base<>x.requested_qty_base)
    OR (SELECT count(*) FROM receivable_ledger r WHERE r.company_id=NEW.company_id
          AND r.posting_id=NEW.receivable_posting_id)<>(CASE WHEN NEW.refund_amount>0 THEN 2 ELSE 1 END)
    OR NOT EXISTS(SELECT 1 FROM receivable_ledger r WHERE r.company_id=NEW.company_id
      AND r.posting_id=NEW.receivable_posting_id AND r.sequence_no=1 AND r.entry_type='RETURN_CREDIT'
      AND r.amount_delta=-NEW.return_value AND r.sales_invoice_id=inv.id AND r.customer_id=inv.customer_id
      AND r.reference_type='sales_return_settlement' AND r.reference_id=NEW.id)
    OR (NEW.refund_amount>0 AND NOT EXISTS(SELECT 1 FROM receivable_ledger r WHERE r.company_id=NEW.company_id
      AND r.posting_id=NEW.receivable_posting_id AND r.sequence_no=2 AND r.entry_type='RETURN_REFUND'
      AND r.amount_delta=NEW.refund_amount AND r.sales_invoice_id=inv.id AND r.customer_id=inv.customer_id
      AND r.reference_type='sales_return_settlement' AND r.reference_id=NEW.id))
    OR balance<>NEW.invoice_balance_before-NEW.offset_amount OR balance<0
    OR (NEW.refund_amount>0 AND balance<>0)
    OR inv.remaining_amount_cache<>balance OR inv.paid_amount_cache+inv.remaining_amount_cache<>inv.original_amount
  THEN RAISE EXCEPTION 'Sales return settlement does not match its receivable' USING ERRCODE='23514'; END IF;
  IF NEW.refund_method='DEPOSIT' THEN
    -- DEP-04: no drawer; the refund becomes the customer's deposit, one RETURN_REFUND entry.
    IF NEW.refund_amount<=0
      OR (SELECT count(*) FROM customer_deposit_ledger d WHERE d.company_id=NEW.company_id
            AND d.posting_id=NEW.deposit_posting_id)<>1
      OR NOT EXISTS(SELECT 1 FROM customer_deposit_ledger d WHERE d.company_id=NEW.company_id
        AND d.posting_id=NEW.deposit_posting_id AND d.entry_type='RETURN_REFUND'
        AND d.amount_delta=NEW.refund_amount AND d.customer_id=inv.customer_id
        AND d.reference_type='sales_return_settlement' AND d.reference_id=NEW.id) THEN
      RAISE EXCEPTION 'Sales return deposit refund must credit the customer''s deposit' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.refund_method='TRANSFER' THEN
    -- RFD-01: no drawer; the approved transfer request was paid by the Owner/Finance with a reference.
    IF NEW.refund_amount<=0 OR NOT EXISTS(SELECT 1 FROM sales_return_refund_transfers t
        JOIN approval_requests a ON a.company_id=t.company_id AND a.id=t.approval_request_id
        WHERE t.company_id=NEW.company_id AND t.id=NEW.refund_transfer_id AND t.sales_return_id=NEW.sales_return_id
          AND t.status='PAID' AND t.refund_amount=NEW.refund_amount AND t.offset_amount=NEW.offset_amount
          AND t.paid_by=NEW.actor_id AND a.status='APPROVED') THEN
      RAISE EXCEPTION 'Sales return transfer refund must be approved and paid' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.refund_amount>0 THEN
    SELECT * INTO s FROM cash_sessions WHERE company_id=NEW.company_id AND id=NEW.cash_session_id;
    IF s.status<>'OPEN' OR s.cashier_id<>NEW.actor_id OR s.branch_id<>h.branch_id
      OR (SELECT count(*) FROM cash_movements m WHERE m.company_id=NEW.company_id
            AND m.posting_id=NEW.cash_posting_id)<>1
      OR NOT EXISTS(SELECT 1 FROM cash_movements m WHERE m.company_id=NEW.company_id
        AND m.posting_id=NEW.cash_posting_id AND m.cash_session_id=s.id AND m.movement_type='SALES_RETURN_REFUND'
        AND m.amount_delta=-NEW.refund_amount AND m.reference_type='sales_return_settlement' AND m.reference_id=NEW.id)
      OR s.expected_amount_cache<>s.opening_amount+(SELECT coalesce(sum(m.amount_delta),0) FROM cash_movements m
        WHERE m.company_id=s.company_id AND m.cash_session_id=s.id)
      OR s.expected_amount_cache<0 THEN
      RAISE EXCEPTION 'Sales return refund must leave the settling cashier''s own open drawer' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NULL;
END $$;

-- A RETURN_REFUND deposit entry belongs to exactly one deposit-route settlement.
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
  IF NEW.entry_type='WITHDRAW' AND NOT EXISTS(SELECT 1 FROM customer_deposit_withdrawals w
      WHERE w.company_id=NEW.company_id AND w.id=NEW.reference_id AND w.deposit_posting_id=NEW.posting_id
        AND w.status='PAID') THEN
    RAISE EXCEPTION 'A deposit withdrawal entry needs its paid withdrawal' USING ERRCODE='23514';
  END IF;
  IF NEW.entry_type='RETURN_REFUND' AND NOT EXISTS(SELECT 1 FROM sales_return_settlements k
      WHERE k.company_id=NEW.company_id AND k.id=NEW.reference_id AND k.deposit_posting_id=NEW.posting_id
        AND k.refund_method='DEPOSIT') THEN
    RAISE EXCEPTION 'A return deposit entry needs its sales return settlement' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
