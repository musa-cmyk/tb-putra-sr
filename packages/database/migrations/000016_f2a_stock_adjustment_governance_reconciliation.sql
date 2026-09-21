DROP TRIGGER stock_adjustments_update_guard ON stock_adjustments;
DROP TRIGGER stock_adjustment_items_mutation_guard ON stock_adjustment_items;

ALTER TABLE stock_adjustments DROP CONSTRAINT stock_adjustments_status_times_ck;
ALTER TABLE stock_adjustments DROP CONSTRAINT stock_adjustments_status_ck;

UPDATE stock_adjustments
SET status = 'PENDING_APPROVAL'
WHERE status = 'REJECTED';

ALTER TABLE stock_adjustments ADD CONSTRAINT stock_adjustments_status_ck CHECK (
  status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'POSTED', 'CANCELLED')
);

ALTER TABLE stock_adjustments ADD CONSTRAINT stock_adjustments_status_times_ck CHECK (
  (status = 'DRAFT' AND submitted_at IS NULL AND submitted_by IS NULL AND posted_at IS NULL AND posted_by IS NULL AND cancelled_at IS NULL AND cancelled_by IS NULL)
  OR (status IN ('PENDING_APPROVAL', 'APPROVED') AND submitted_at IS NOT NULL AND submitted_by IS NOT NULL AND approval_request_id IS NOT NULL AND posted_at IS NULL AND posted_by IS NULL AND cancelled_at IS NULL AND cancelled_by IS NULL)
  OR (status = 'POSTED' AND submitted_at IS NOT NULL AND submitted_by IS NOT NULL AND approval_request_id IS NOT NULL AND posted_at IS NOT NULL AND posted_by IS NOT NULL AND cancelled_at IS NULL AND cancelled_by IS NULL)
  OR (status = 'CANCELLED' AND posted_at IS NULL AND posted_by IS NULL AND cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL AND (
    (submitted_at IS NULL AND submitted_by IS NULL AND approval_request_id IS NULL)
    OR (submitted_at IS NOT NULL AND submitted_by IS NOT NULL AND approval_request_id IS NOT NULL)
  ))
);

CREATE OR REPLACE FUNCTION enforce_stock_adjustment_update() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  linked_approval_status varchar(24);
BEGIN
  IF NEW.company_id IS DISTINCT FROM OLD.company_id
    OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.document_no IS DISTINCT FROM OLD.document_no
    OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
    OR NEW.warehouse_id IS DISTINCT FROM OLD.warehouse_id
    OR NEW.adjustment_type IS DISTINCT FROM OLD.adjustment_type
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
  THEN
    RAISE EXCEPTION 'stock adjustment identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.version_no <> OLD.version_no + 1 THEN
    RAISE EXCEPTION 'stock adjustment version_no must increment by one' USING ERRCODE = '23514';
  END IF;
  IF OLD.approval_request_id IS NOT NULL THEN
    SELECT status INTO linked_approval_status FROM approval_requests
    WHERE company_id = OLD.company_id AND id = OLD.approval_request_id;
  END IF;
  IF OLD.status = 'DRAFT' AND NEW.status NOT IN ('DRAFT', 'PENDING_APPROVAL', 'CANCELLED') THEN
    RAISE EXCEPTION 'invalid stock adjustment transition from DRAFT' USING ERRCODE = '23514';
  ELSIF OLD.status = 'PENDING_APPROVAL' AND NEW.status NOT IN ('PENDING_APPROVAL', 'APPROVED', 'CANCELLED') THEN
    RAISE EXCEPTION 'invalid stock adjustment transition from PENDING_APPROVAL' USING ERRCODE = '23514';
  ELSIF OLD.status = 'APPROVED' AND NEW.status NOT IN ('APPROVED', 'POSTED') THEN
    RAISE EXCEPTION 'invalid stock adjustment transition from APPROVED' USING ERRCODE = '23514';
  ELSIF OLD.status IN ('POSTED', 'CANCELLED') THEN
    RAISE EXCEPTION 'terminal stock adjustment is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'PENDING_APPROVAL' AND NEW.status = 'CANCELLED'
    AND linked_approval_status NOT IN ('REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED') THEN
    RAISE EXCEPTION 'pending stock adjustment may be cancelled only after terminal non-approval' USING ERRCODE = '23514';
  END IF;
  IF OLD.status <> 'DRAFT' AND (
    NEW.reason_code_id IS DISTINCT FROM OLD.reason_code_id
    OR NEW.notes IS DISTINCT FROM OLD.notes
  ) AND NOT (OLD.status = 'PENDING_APPROVAL' AND linked_approval_status IN ('REJECTED', 'RETURNED')) THEN
    RAISE EXCEPTION 'submitted stock adjustment content is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER stock_adjustments_update_guard
BEFORE UPDATE ON stock_adjustments
FOR EACH ROW EXECUTE FUNCTION enforce_stock_adjustment_update();

CREATE OR REPLACE FUNCTION enforce_stock_adjustment_item_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_status varchar(24);
  parent_warehouse uuid;
  parent_editable boolean;
BEGIN
  SELECT adjustment.status, adjustment.warehouse_id,
    adjustment.status = 'DRAFT' OR (
      adjustment.status = 'PENDING_APPROVAL' AND request.status IN ('REJECTED', 'RETURNED')
    )
  INTO parent_status, parent_warehouse, parent_editable
  FROM stock_adjustments adjustment
  LEFT JOIN approval_requests request
    ON request.company_id = adjustment.company_id AND request.id = adjustment.approval_request_id
  WHERE adjustment.company_id = COALESCE(NEW.company_id, OLD.company_id)
    AND adjustment.id = COALESCE(NEW.stock_adjustment_id, OLD.stock_adjustment_id)
  FOR UPDATE OF adjustment;

  IF TG_OP IN ('INSERT', 'DELETE') AND NOT parent_editable THEN
    RAISE EXCEPTION 'stock adjustment items are not editable in the current workflow state' USING ERRCODE = '23514';
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.company_id IS DISTINCT FROM NEW.company_id
      OR OLD.stock_adjustment_id IS DISTINCT FROM NEW.stock_adjustment_id
      OR OLD.id IS DISTINCT FROM NEW.id
      OR OLD.line_no IS DISTINCT FROM NEW.line_no
    THEN
      RAISE EXCEPTION 'stock adjustment item identity is immutable' USING ERRCODE = '23514';
    END IF;
    IF parent_editable THEN
      IF NEW.inventory_posting_id IS NOT NULL OR NEW.inventory_ledger_id IS NOT NULL THEN
        RAISE EXCEPTION 'editable stock adjustment item cannot reference posting evidence' USING ERRCODE = '23514';
      END IF;
    ELSIF parent_status = 'APPROVED' THEN
      IF NEW.sku_id IS DISTINCT FROM OLD.sku_id
        OR NEW.stock_location_id IS DISTINCT FROM OLD.stock_location_id
        OR NEW.sku_unit_id IS DISTINCT FROM OLD.sku_unit_id
        OR NEW.quantity_delta IS DISTINCT FROM OLD.quantity_delta
        OR NEW.qty_delta_base IS DISTINCT FROM OLD.qty_delta_base
        OR NEW.reason_code_id IS DISTINCT FROM OLD.reason_code_id
        OR NEW.note IS DISTINCT FROM OLD.note
        OR OLD.inventory_posting_id IS NOT NULL
        OR OLD.inventory_ledger_id IS NOT NULL
        OR NEW.inventory_posting_id IS NULL
        OR NEW.inventory_ledger_id IS NULL
      THEN
        RAISE EXCEPTION 'approved stock adjustment item permits posting evidence only' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'submitted stock adjustment items are immutable' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_OP <> 'DELETE' AND NOT EXISTS (
    SELECT 1 FROM stock_locations location
    WHERE location.company_id = NEW.company_id AND location.id = NEW.stock_location_id
      AND location.warehouse_id = parent_warehouse AND location.location_type = 'WAREHOUSE'
      AND location.active = true AND location.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'stock adjustment location must belong to the header warehouse' USING ERRCODE = '23514';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER stock_adjustment_items_mutation_guard
BEFORE INSERT OR UPDATE OR DELETE ON stock_adjustment_items
FOR EACH ROW EXECUTE FUNCTION enforce_stock_adjustment_item_mutation();

COMMENT ON COLUMN stock_adjustments.status IS
  'Canonical document state only; approval outcomes remain on the linked approval request.';
