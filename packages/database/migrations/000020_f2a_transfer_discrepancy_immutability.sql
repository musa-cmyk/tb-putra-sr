CREATE OR REPLACE FUNCTION enforce_transfer_discrepancy_evidence() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'transfer discrepancy evidence cannot be deleted'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN'
      OR NEW.approval_request_id IS NOT NULL
      OR NEW.version_no <> 1
      OR NEW.resolved_at IS NOT NULL
      OR NEW.resolved_by IS NOT NULL
    THEN
      RAISE EXCEPTION 'transfer discrepancy evidence must start in OPEN state'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.company_id IS DISTINCT FROM OLD.company_id
    OR NEW.stock_transfer_id IS DISTINCT FROM OLD.stock_transfer_id
    OR NEW.stock_transfer_item_id IS DISTINCT FROM OLD.stock_transfer_item_id
    OR NEW.transfer_receipt_item_id IS DISTINCT FROM OLD.transfer_receipt_item_id
    OR NEW.category IS DISTINCT FROM OLD.category
    OR NEW.quantity_base IS DISTINCT FROM OLD.quantity_base
    OR NEW.reason_code_id IS DISTINCT FROM OLD.reason_code_id
    OR NEW.notes IS DISTINCT FROM OLD.notes
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
  THEN
    RAISE EXCEPTION 'transfer discrepancy evidence fields are immutable'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.version_no <> OLD.version_no + 1 THEN
    RAISE EXCEPTION 'transfer discrepancy version_no must increment by one'
      USING ERRCODE = '23514';
  END IF;

  IF OLD.status = 'OPEN' AND NEW.status = 'PENDING_APPROVAL' THEN
    IF OLD.approval_request_id IS NOT NULL
      OR NEW.approval_request_id IS NULL
      OR NEW.resolved_at IS NOT NULL
      OR NEW.resolved_by IS NOT NULL
      OR NOT EXISTS (
        SELECT 1
        FROM approval_requests request
        WHERE request.company_id = NEW.company_id
          AND request.id = NEW.approval_request_id
          AND request.subject_type = 'inventory.stock_transfer_discrepancy'
          AND request.subject_id = NEW.id
          AND request.action_code = 'inventory.transfer.discrepancy.resolve'
          AND request.status IN ('PENDING', 'IN_REVIEW')
      )
    THEN
      RAISE EXCEPTION 'transfer discrepancy approval transition requires its canonical open approval request'
        USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.status = 'PENDING_APPROVAL' AND NEW.status = 'RESOLVED' THEN
    IF NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id
      OR NEW.approval_request_id IS NULL
      OR OLD.resolved_at IS NOT NULL
      OR OLD.resolved_by IS NOT NULL
      OR NEW.resolved_at IS NULL
      OR NEW.resolved_by IS NULL
      OR NOT EXISTS (
        SELECT 1
        FROM transfer_discrepancy_resolutions resolution
        WHERE resolution.company_id = NEW.company_id
          AND resolution.transfer_discrepancy_id = NEW.id
          AND resolution.approval_request_id = NEW.approval_request_id
          AND resolution.quantity_base = NEW.quantity_base
          AND resolution.resolved_at = NEW.resolved_at
          AND resolution.resolved_by = NEW.resolved_by
      )
    THEN
      RAISE EXCEPTION 'resolved transfer discrepancy requires matching append-only resolution evidence'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'invalid transfer discrepancy lifecycle transition'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER transfer_discrepancies_evidence_guard
BEFORE INSERT OR UPDATE OR DELETE ON transfer_discrepancies
FOR EACH ROW EXECUTE FUNCTION enforce_transfer_discrepancy_evidence();

COMMENT ON FUNCTION enforce_transfer_discrepancy_evidence() IS
  'Makes transfer discrepancy identity/evidence immutable and permits only canonical approval and resolution lifecycle projections.';

