-- RET-06 (Owner decisions 2026-11-26 RET-04 "faktur kredit memotong utang dulu" and 2026-12-03:
-- the cashier refunds from the drawer of the day's transactions; the Pemeriksa's approval of the
-- request is enough, no second approval). Lock API RET-06 settlements; workflow 03-F §13-§15.
-- A fully RECEIVED sales return is settled once, for its value from the invoice (BR-10.06):
-- - first it reduces what the customer still owes on that invoice (offset);
-- - the rest, if any, is paid back in cash from the settling cashier's own open drawer.
-- Receivable: RETURN_CREDIT (-value) and, when cash goes back, RETURN_REFUND (+refund), so the
-- invoice balance drops by exactly the offset; the offset counts as settled on the invoice cache
-- (paid + remaining = original stays true). Cash: one SALES_RETURN_REFUND movement (-refund).
-- The return becomes SETTLED. Additive: one catalog permission without production grant, one
-- immutable table, the header guard re-created with the new transition, and a commit check.

INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000944','return.sales.settle','return.sales','settle','Selesaikan retur: potong piutang lalu kembalikan uang tunai dari laci',true)
ON CONFLICT(code) DO NOTHING;

CREATE TABLE sales_return_settlements (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  sales_return_id uuid NOT NULL,
  sales_invoice_id uuid NOT NULL,
  return_value numeric(19,2) NOT NULL CHECK(return_value>0),
  offset_amount numeric(19,2) NOT NULL CHECK(offset_amount>=0),
  refund_amount numeric(19,2) NOT NULL CHECK(refund_amount>=0),
  invoice_balance_before numeric(19,2) NOT NULL CHECK(invoice_balance_before>=0),
  receivable_posting_id uuid NOT NULL,
  cash_session_id uuid,
  cash_posting_id uuid,
  return_version_before integer NOT NULL CHECK(return_version_before>0),
  return_version_after integer NOT NULL CHECK(return_version_after=return_version_before+1),
  actor_id uuid NOT NULL,
  settled_at timestamptz NOT NULL,
  settle_txid bigint NOT NULL DEFAULT txid_current(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,id), UNIQUE(company_id,sales_return_id), UNIQUE(company_id,receivable_posting_id),
  CHECK(offset_amount+refund_amount=return_value),
  CHECK(offset_amount=LEAST(return_value,invoice_balance_before)),
  CHECK((refund_amount>0)=(cash_session_id IS NOT NULL) AND (refund_amount>0)=(cash_posting_id IS NOT NULL)),
  FOREIGN KEY(company_id,sales_return_id) REFERENCES sales_returns(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sales_invoice_id) REFERENCES sales_invoices(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,cash_session_id) REFERENCES cash_sessions(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,actor_id) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX sales_return_settlements_session_idx ON sales_return_settlements(company_id,cash_session_id);

CREATE FUNCTION guard_sales_return_settlement_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Sales return settlements are immutable' USING ERRCODE='23514'; END IF;
  IF NEW.settle_txid<>txid_current() THEN
    RAISE EXCEPTION 'A sales return settlement is written in its own transaction' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_return_settlements_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_return_settlements
  FOR EACH ROW EXECUTE FUNCTION guard_sales_return_settlement_write();
CREATE TRIGGER sales_return_settlements_no_truncate BEFORE TRUNCATE ON sales_return_settlements
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- Header: as in 000091, plus RECEIVED -> SETTLED only with this version's settlement written in
-- the same transaction.
CREATE OR REPLACE FUNCTION guard_sales_return_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE request_status text;
  fixed text[] := ARRAY['status','version_no','updated_at','updated_by','approval_request_id',
    'approved_at','approved_by','ended_at'];
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Sales return history is preserved' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'REQUESTED' OR NEW.version_no<>1 OR NEW.approval_request_id IS NOT NULL
      OR NEW.approved_at IS NOT NULL OR NEW.approved_by IS NOT NULL OR NEW.ended_at IS NOT NULL
      OR NEW.request_txid<>txid_current() THEN
      RAISE EXCEPTION 'A sales return starts as an unbound request' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW)-fixed) IS DISTINCT FROM (to_jsonb(OLD)-fixed) THEN
    RAISE EXCEPTION 'Sales return request facts are immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.status='REQUESTED' AND NEW.status='REQUESTED' THEN
    IF OLD.approval_request_id IS NOT NULL OR NEW.approval_request_id IS NULL
      OR NEW.version_no<>OLD.version_no OR OLD.request_txid<>txid_current()
      OR (to_jsonb(NEW)-'approval_request_id') IS DISTINCT FROM (to_jsonb(OLD)-'approval_request_id') THEN
      RAISE EXCEPTION 'A sales return binds its approval request exactly once' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.version_no<>OLD.version_no+1 OR OLD.approval_request_id IS NULL
    OR NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id OR NEW.updated_by IS NULL THEN
    RAISE EXCEPTION 'Sales return outcome keeps its approval and advances the version' USING ERRCODE='23514';
  END IF;
  SELECT status INTO request_status FROM approval_requests WHERE company_id=NEW.company_id AND id=NEW.approval_request_id;
  IF OLD.status='REQUESTED' AND NEW.status='APPROVED' THEN
    IF request_status NOT IN ('PENDING','IN_REVIEW','APPROVED') OR NEW.approved_at IS NULL
      OR NEW.approved_by IS NULL OR NEW.approved_by=OLD.created_by OR NEW.ended_at IS NOT NULL THEN
      RAISE EXCEPTION 'A sales return is approved only by an independent checker' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status='REQUESTED' AND NEW.status IN ('REJECTED','CANCELLED') THEN
    IF request_status NOT IN ('REJECTED','RETURNED','CANCELLED','EXPIRED') OR NEW.ended_at IS NULL
      OR NEW.approved_at IS NOT NULL OR NEW.approved_by IS NOT NULL
      OR (NEW.status='REJECTED')<>(request_status='REJECTED') THEN
      RAISE EXCEPTION 'Only a sales return whose approval ended can be closed' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('APPROVED','RECEIVING') AND NEW.status IN ('RECEIVING','RECEIVED') THEN
    IF NEW.approved_at IS DISTINCT FROM OLD.approved_at OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
      OR NEW.ended_at IS NOT NULL
      OR NOT EXISTS(SELECT 1 FROM sales_return_receipts k WHERE k.company_id=NEW.company_id
        AND k.sales_return_id=NEW.id AND k.receipt_txid=txid_current()
        AND k.return_version_before=OLD.version_no AND k.status_after=NEW.status) THEN
      RAISE EXCEPTION 'A sales return is received only through its receipt' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status='RECEIVED' AND NEW.status='SETTLED' THEN
    IF NEW.approved_at IS DISTINCT FROM OLD.approved_at OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
      OR NEW.ended_at IS NOT NULL
      OR NOT EXISTS(SELECT 1 FROM sales_return_settlements k WHERE k.company_id=NEW.company_id
        AND k.sales_return_id=NEW.id AND k.settle_txid=txid_current()
        AND k.return_version_before=OLD.version_no) THEN
      RAISE EXCEPTION 'A sales return is settled only through its settlement' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Sales return transition is not available' USING ERRCODE='23514';
END $$;

-- Commit check of a settlement: the return is SETTLED at the recorded version and was fully
-- received; the value is the return's; the receivable posting is exactly RETURN_CREDIT (-value)
-- plus RETURN_REFUND (+refund) when cash goes back, on this invoice and customer; the invoice
-- balance dropped by exactly the offset, cash goes back only once nothing is owed any more, and
-- the invoice cache agrees with its ledger; the cash is one SALES_RETURN_REFUND (-refund) in the
-- settling cashier's own open drawer, whose expected amount agrees with its movements.
CREATE FUNCTION check_sales_return_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF NEW.refund_amount>0 THEN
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
CREATE CONSTRAINT TRIGGER sales_return_settlements_valid AFTER INSERT ON sales_return_settlements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_sales_return_settlement();
