-- RET-07 (Owner decision 2026-12-04: the customer must bring every returned item; otherwise the
-- return is not accepted). Two effects:
-- - a receipt takes in the whole return at once, so a new receipt always leaves the return
--   RECEIVED (no partial RECEIVING any more); NOT VALID keeps any earlier partial row readable;
-- - an APPROVED return whose goods were not brought can be cancelled (no stock or money moved).
-- The header guard of 000092 is re-created with the APPROVED -> CANCELLED transition.

ALTER TABLE sales_return_receipts ADD CONSTRAINT sales_return_receipts_complete
  CHECK(status_after='RECEIVED') NOT VALID;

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
  IF OLD.status='APPROVED' AND NEW.status='CANCELLED' THEN
    IF NEW.approved_at IS DISTINCT FROM OLD.approved_at OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
      OR NEW.ended_at IS NULL
      OR EXISTS(SELECT 1 FROM sales_return_receipts k WHERE k.company_id=NEW.company_id
        AND k.sales_return_id=NEW.id) THEN
      RAISE EXCEPTION 'Only an approved sales return with no goods received can be cancelled' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Sales return transition is not available' USING ERRCODE='23514';
END $$;
