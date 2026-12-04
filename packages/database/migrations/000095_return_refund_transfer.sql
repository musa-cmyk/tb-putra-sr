-- RFD-01 (Owner decision 2026-11-26: money paid by transfer/QRIS goes back by transfer from the
-- Owner/Finance, approved by the Pemeriksa, with the transfer reference recorded; never from the
-- cash drawer). For a fully received sales return whose invoice was paid (in part) by transfer or
-- QRIS and whose value is not all offset against what is still owed:
-- 1. the cashier requests a transfer refund (`return.sales.settle`), computed like RET-06
--    (offset what is owed first, the rest is refunded); the Pemeriksa approves it through F0-B
--    (subject sales.return.refund, action return.sales.refund_transfer);
-- 2. the Owner/Finance (`return.sales.refund_transfer`) records the transfer (company bank +
--    reference) and the return is settled: receivable RETURN_CREDIT/RETURN_REFUND exactly as
--    RET-06, no cash movement.
-- Additive: one catalog permission without production grant, one table, settlement columns, the
-- settlement commit check re-created with the transfer branch.

INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000946','return.sales.refund_transfer','return.sales','refund_transfer','Catat transfer balik pengembalian uang retur (Pemilik/Keuangan)',true)
ON CONFLICT(code) DO NOTHING;

CREATE TABLE sales_return_refund_transfers (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  sales_return_id uuid NOT NULL,
  status varchar(16) NOT NULL CHECK(status IN ('REQUESTED','APPROVED','PAID','REJECTED','CANCELLED')),
  return_value numeric(19,2) NOT NULL CHECK(return_value>0),
  offset_amount numeric(19,2) NOT NULL CHECK(offset_amount>=0),
  refund_amount numeric(19,2) NOT NULL CHECK(refund_amount>0),
  approval_request_id uuid,
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL,
  bank_id uuid,
  reference_no varchar(160),
  paid_by uuid,
  paid_at timestamptz,
  ended_at timestamptz,
  version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  request_txid bigint NOT NULL DEFAULT txid_current(),
  UNIQUE(company_id,id),
  CHECK(offset_amount+refund_amount=return_value),
  CHECK((status='PAID')=(bank_id IS NOT NULL AND reference_no IS NOT NULL AND paid_by IS NOT NULL AND paid_at IS NOT NULL)),
  CHECK(reference_no IS NULL OR length(btrim(reference_no)) BETWEEN 1 AND 160),
  CHECK(paid_by IS NULL OR paid_by<>requested_by),
  FOREIGN KEY(company_id,sales_return_id) REFERENCES sales_returns(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,bank_id) REFERENCES banks(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,requested_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,paid_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
-- One live (requested, approved or paid) transfer refund per return; a transfer reference is used once per bank.
CREATE UNIQUE INDEX sales_return_refund_transfers_live_uq ON sales_return_refund_transfers(company_id,sales_return_id)
  WHERE status IN ('REQUESTED','APPROVED','PAID');
CREATE UNIQUE INDEX sales_return_refund_transfers_reference_uq ON sales_return_refund_transfers(company_id,bank_id,reference_no)
  WHERE status='PAID';

CREATE FUNCTION guard_sales_return_refund_transfer_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE request_status text;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Transfer refund history is preserved' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'REQUESTED' OR NEW.version_no<>1 OR NEW.approval_request_id IS NOT NULL
      OR NEW.bank_id IS NOT NULL OR NEW.paid_by IS NOT NULL OR NEW.ended_at IS NOT NULL
      OR NEW.request_txid<>txid_current()
      OR NOT EXISTS(SELECT 1 FROM sales_returns h WHERE h.company_id=NEW.company_id
        AND h.id=NEW.sales_return_id AND h.status='RECEIVED' AND h.return_value=NEW.return_value) THEN
      RAISE EXCEPTION 'A transfer refund starts as an unbound request of a received return' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW)-ARRAY['status','version_no','approval_request_id','bank_id','reference_no','paid_by','paid_at','ended_at'])
     IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version_no','approval_request_id','bank_id','reference_no','paid_by','paid_at','ended_at']) THEN
    RAISE EXCEPTION 'Transfer refund facts are immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.status='REQUESTED' AND NEW.status='REQUESTED' THEN
    IF OLD.approval_request_id IS NOT NULL OR NEW.approval_request_id IS NULL OR NEW.version_no<>OLD.version_no
      OR OLD.request_txid<>txid_current() THEN
      RAISE EXCEPTION 'A transfer refund binds its approval exactly once' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.version_no<>OLD.version_no+1 OR NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id THEN
    RAISE EXCEPTION 'Transfer refund outcome keeps its approval and advances the version' USING ERRCODE='23514';
  END IF;
  SELECT status INTO request_status FROM approval_requests WHERE company_id=NEW.company_id AND id=NEW.approval_request_id;
  IF OLD.status='REQUESTED' AND NEW.status='APPROVED' AND request_status IN ('PENDING','IN_REVIEW','APPROVED')
    AND NEW.bank_id IS NULL AND NEW.ended_at IS NULL THEN RETURN NEW; END IF;
  IF OLD.status='REQUESTED' AND NEW.status IN ('REJECTED','CANCELLED')
    AND request_status IN ('REJECTED','RETURNED','CANCELLED','EXPIRED') AND NEW.ended_at IS NOT NULL
    AND (NEW.status='REJECTED')=(request_status='REJECTED') THEN RETURN NEW; END IF;
  IF OLD.status='APPROVED' AND NEW.status='PAID' AND request_status='APPROVED' AND NEW.ended_at IS NULL
    AND EXISTS(SELECT 1 FROM sales_return_settlements k WHERE k.company_id=NEW.company_id
      AND k.refund_transfer_id=NEW.id AND k.settle_txid=txid_current()) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Transfer refund transition is not available' USING ERRCODE='23514';
END $$;
CREATE TRIGGER sales_return_refund_transfers_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_return_refund_transfers
  FOR EACH ROW EXECUTE FUNCTION guard_sales_return_refund_transfer_write();
CREATE TRIGGER sales_return_refund_transfers_no_truncate BEFORE TRUNCATE ON sales_return_refund_transfers
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- Settlement: refunds are paid by CASH (RET-06, drawer) or by TRANSFER (RFD-01).
ALTER TABLE sales_return_settlements ADD COLUMN refund_method varchar(16);
ALTER TABLE sales_return_settlements ADD COLUMN refund_transfer_id uuid;
ALTER TABLE sales_return_settlements ADD CONSTRAINT sales_return_settlements_refund_transfer_fk
  FOREIGN KEY(company_id,refund_transfer_id) REFERENCES sales_return_refund_transfers(company_id,id) ON DELETE RESTRICT;
ALTER TABLE sales_return_settlements DROP CONSTRAINT sales_return_settlements_check3;
ALTER TABLE sales_return_settlements ADD CONSTRAINT sales_return_settlements_refund_route CHECK(
  (refund_amount=0 AND refund_method IS NULL AND cash_session_id IS NULL AND cash_posting_id IS NULL AND refund_transfer_id IS NULL)
  OR (refund_amount>0 AND coalesce(refund_method,'CASH')='CASH' AND cash_session_id IS NOT NULL AND cash_posting_id IS NOT NULL AND refund_transfer_id IS NULL)
  OR (refund_amount>0 AND refund_method='TRANSFER' AND cash_session_id IS NULL AND cash_posting_id IS NULL AND refund_transfer_id IS NOT NULL));
CREATE UNIQUE INDEX sales_return_settlements_transfer_uq ON sales_return_settlements(company_id,refund_transfer_id)
  WHERE refund_transfer_id IS NOT NULL;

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
  IF NEW.refund_method='TRANSFER' THEN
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
