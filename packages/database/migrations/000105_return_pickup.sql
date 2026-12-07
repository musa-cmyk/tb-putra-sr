-- PICKUP-01 (Owner 2026-12-07, provisional answer R-2 in TBPSR_CLIENT_QUESTIONS): a return the store
-- picks up from the customer. It is requested like any return and the Pemeriksa approves or
-- rejects it (RET-03, unchanged); the request names the delivery zone and that zone's fee is fixed
-- on the return as the pickup fee. At settlement the pickup fee is taken from the return value too
-- (after the restocking fee): the invoice is credited (value - restocking fee - pickup fee).

ALTER TABLE sales_returns
  ADD COLUMN pickup_zone_id uuid,
  ADD COLUMN pickup_fee numeric(19,2) NOT NULL DEFAULT 0 CHECK(pickup_fee>=0),
  ADD CONSTRAINT sales_returns_pickup_zone_fk FOREIGN KEY(company_id,pickup_zone_id)
    REFERENCES delivery_zones(company_id,id) ON DELETE RESTRICT,
  ADD CONSTRAINT sales_returns_pickup_shape CHECK(pickup_zone_id IS NOT NULL OR pickup_fee=0),
  ADD CONSTRAINT sales_returns_pickup_below_value CHECK(pickup_fee<return_value);

ALTER TABLE sales_return_settlements ADD COLUMN pickup_fee numeric(19,2) NOT NULL DEFAULT 0 CHECK(pickup_fee>=0);
ALTER TABLE sales_return_settlements DROP CONSTRAINT sales_return_settlements_amounts,
  DROP CONSTRAINT sales_return_settlements_offset, DROP CONSTRAINT sales_return_settlements_fee_below_value;
ALTER TABLE sales_return_settlements
  ADD CONSTRAINT sales_return_settlements_amounts
    CHECK(offset_amount+refund_amount=return_value-restocking_fee-pickup_fee),
  ADD CONSTRAINT sales_return_settlements_offset
    CHECK(offset_amount=LEAST(return_value-restocking_fee-pickup_fee,invoice_balance_before)),
  ADD CONSTRAINT sales_return_settlements_fee_below_value CHECK(restocking_fee+pickup_fee<return_value);

ALTER TABLE sales_return_refund_transfers ADD COLUMN pickup_fee numeric(19,2) NOT NULL DEFAULT 0 CHECK(pickup_fee>=0);
ALTER TABLE sales_return_refund_transfers DROP CONSTRAINT sales_return_refund_transfers_amounts;
ALTER TABLE sales_return_refund_transfers ADD CONSTRAINT sales_return_refund_transfers_amounts
  CHECK(offset_amount+refund_amount=return_value-restocking_fee-pickup_fee);

CREATE OR REPLACE FUNCTION check_sales_return_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h sales_returns%ROWTYPE; inv sales_invoices%ROWTYPE; s cash_sessions%ROWTYPE; balance numeric;
BEGIN
  SELECT * INTO h FROM sales_returns WHERE company_id=NEW.company_id AND id=NEW.sales_return_id;
  SELECT * INTO inv FROM sales_invoices WHERE company_id=NEW.company_id AND id=NEW.sales_invoice_id;
  SELECT coalesce(sum(amount_delta),0) INTO balance FROM receivable_ledger
    WHERE company_id=NEW.company_id AND sales_invoice_id=NEW.sales_invoice_id;
  IF h.status<>'SETTLED' OR h.version_no<>NEW.return_version_after OR h.sales_invoice_id<>NEW.sales_invoice_id
    OR h.return_value<>NEW.return_value
    -- FEE-01: the fee is recomputed from the stored rates and the received conditions.
    OR NEW.restocking_fee<>sales_return_restocking_fee(NEW.company_id,NEW.sales_return_id,
      NEW.restock_sellable_pct,NEW.restock_damaged_pct)
    -- PICKUP-01: the pickup fee fixed on the return request.
    OR NEW.pickup_fee<>h.pickup_fee
    OR inv.status NOT IN ('POSTED','LOCKED')
    OR EXISTS(SELECT 1 FROM sales_return_items x WHERE x.company_id=h.company_id AND x.sales_return_id=h.id
      AND x.received_qty_base<>x.requested_qty_base)
    OR (SELECT count(*) FROM receivable_ledger r WHERE r.company_id=NEW.company_id
          AND r.posting_id=NEW.receivable_posting_id)<>(CASE WHEN NEW.refund_amount>0 THEN 2 ELSE 1 END)
    OR NOT EXISTS(SELECT 1 FROM receivable_ledger r WHERE r.company_id=NEW.company_id
      AND r.posting_id=NEW.receivable_posting_id AND r.sequence_no=1 AND r.entry_type='RETURN_CREDIT'
      AND r.amount_delta=-(NEW.return_value-NEW.restocking_fee-NEW.pickup_fee) AND r.sales_invoice_id=inv.id AND r.customer_id=inv.customer_id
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
          AND t.restocking_fee=NEW.restocking_fee AND t.pickup_fee=NEW.pickup_fee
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
