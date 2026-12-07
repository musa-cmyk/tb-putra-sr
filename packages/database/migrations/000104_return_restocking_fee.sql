-- FEE-01 (Owner 2026-12-07, provisional answer R-1 in TBPSR_CLIENT_QUESTIONS): restocking fee on a
-- sales return. The Owner sets two rates (goods received sellable / damaged, 0-50%); with no
-- setting the fee is 0, exactly as before. At settlement the fee is taken from the return value:
-- the invoice is credited (return value - fee) and only that is offset or refunded; the fee stays
-- with the store. The rates used are stored on the settlement (and on a transfer-back request) and
-- the database recomputes the fee from them and the received conditions.

INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000960','master.return_fee.manage','master','return_fee.manage','Atur biaya restocking retur',true)
ON CONFLICT(code) DO NOTHING;

CREATE TABLE return_fee_settings (
  company_id uuid PRIMARY KEY REFERENCES companies(id) ON DELETE RESTRICT,
  sellable_pct numeric(5,2) NOT NULL CHECK(sellable_pct BETWEEN 0 AND 50),
  damaged_pct numeric(5,2) NOT NULL CHECK(damaged_pct BETWEEN 0 AND 50),
  version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE FUNCTION guard_return_fee_settings() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Return fee settings are changed, not deleted' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' AND NEW.version_no<>OLD.version_no+1 THEN
    RAISE EXCEPTION 'Return fee settings version moves by one' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER return_fee_settings_guard BEFORE UPDATE OR DELETE ON return_fee_settings
  FOR EACH ROW EXECUTE FUNCTION guard_return_fee_settings();

-- Fee = sum over received goods of (line value x received share x rate of its condition), rounded
-- half up to the cent once for the whole return.
CREATE FUNCTION sales_return_restocking_fee(p_company uuid, p_return uuid, p_sellable numeric, p_damaged numeric)
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT round(coalesce(sum(i.return_value*r.qty_base/i.requested_qty_base
      *CASE r.condition_code WHEN 'SELLABLE' THEN p_sellable ELSE p_damaged END),0)/100,2)::numeric(19,2)
  FROM sales_return_items i
  JOIN sales_return_receipt_items r ON r.company_id=i.company_id AND r.sales_return_item_id=i.id
  WHERE i.company_id=p_company AND i.sales_return_id=p_return
$$;

ALTER TABLE sales_return_settlements
  ADD COLUMN restocking_fee numeric(19,2) NOT NULL DEFAULT 0 CHECK(restocking_fee>=0),
  ADD COLUMN restock_sellable_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK(restock_sellable_pct BETWEEN 0 AND 50),
  ADD COLUMN restock_damaged_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK(restock_damaged_pct BETWEEN 0 AND 50);
ALTER TABLE sales_return_settlements DROP CONSTRAINT sales_return_settlements_check1,
  DROP CONSTRAINT sales_return_settlements_check2;
ALTER TABLE sales_return_settlements
  ADD CONSTRAINT sales_return_settlements_amounts CHECK(offset_amount+refund_amount=return_value-restocking_fee),
  ADD CONSTRAINT sales_return_settlements_offset CHECK(offset_amount=LEAST(return_value-restocking_fee,invoice_balance_before)),
  ADD CONSTRAINT sales_return_settlements_fee_below_value CHECK(restocking_fee<return_value);

ALTER TABLE sales_return_refund_transfers
  ADD COLUMN restocking_fee numeric(19,2) NOT NULL DEFAULT 0 CHECK(restocking_fee>=0),
  ADD COLUMN restock_sellable_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK(restock_sellable_pct BETWEEN 0 AND 50),
  ADD COLUMN restock_damaged_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK(restock_damaged_pct BETWEEN 0 AND 50);
ALTER TABLE sales_return_refund_transfers DROP CONSTRAINT sales_return_refund_transfers_check;
ALTER TABLE sales_return_refund_transfers
  ADD CONSTRAINT sales_return_refund_transfers_amounts CHECK(offset_amount+refund_amount=return_value-restocking_fee);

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
    OR inv.status NOT IN ('POSTED','LOCKED')
    OR EXISTS(SELECT 1 FROM sales_return_items x WHERE x.company_id=h.company_id AND x.sales_return_id=h.id
      AND x.received_qty_base<>x.requested_qty_base)
    OR (SELECT count(*) FROM receivable_ledger r WHERE r.company_id=NEW.company_id
          AND r.posting_id=NEW.receivable_posting_id)<>(CASE WHEN NEW.refund_amount>0 THEN 2 ELSE 1 END)
    OR NOT EXISTS(SELECT 1 FROM receivable_ledger r WHERE r.company_id=NEW.company_id
      AND r.posting_id=NEW.receivable_posting_id AND r.sequence_no=1 AND r.entry_type='RETURN_CREDIT'
      AND r.amount_delta=-(NEW.return_value-NEW.restocking_fee) AND r.sales_invoice_id=inv.id AND r.customer_id=inv.customer_id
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
          AND t.restocking_fee=NEW.restocking_fee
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
