INSERT INTO permissions (id, code, module, action, description, sensitive, created_by, updated_by)
VALUES
  ('10000000-0000-4000-8000-000000000050', 'inventory.adjustment.read', 'inventory.adjustment', 'read', 'Read stock adjustments in effective warehouse scope', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000051', 'inventory.adjustment.create', 'inventory.adjustment', 'create', 'Create and submit stock adjustment drafts', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000052', 'inventory.adjustment.post', 'inventory.adjustment', 'post', 'Post approved stock adjustments through the canonical inventory ledger', true, NULL, NULL)
ON CONFLICT (code) DO UPDATE SET
  module = EXCLUDED.module,
  action = EXCLUDED.action,
  description = EXCLUDED.description,
  sensitive = EXCLUDED.sensitive,
  updated_at = now(),
  version_no = permissions.version_no + 1;

CREATE TABLE stock_adjustments (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  document_no varchar(64) NOT NULL,
  adjustment_type varchar(16) NOT NULL,
  reason_code_id uuid NOT NULL,
  stock_opname_id uuid,
  approval_request_id uuid,
  notes text,
  status varchar(24) NOT NULL DEFAULT 'DRAFT',
  correlation_id varchar(96) NOT NULL,
  submitted_at timestamptz,
  submitted_by uuid,
  posted_at timestamptz,
  posted_by uuid,
  cancelled_at timestamptz,
  cancelled_by uuid,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  CONSTRAINT stock_adjustments_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT stock_adjustments_document_no_uq UNIQUE (company_id, document_no),
  CONSTRAINT stock_adjustments_approval_request_uq UNIQUE (company_id, approval_request_id),
  CONSTRAINT stock_adjustments_type_ck CHECK (adjustment_type ~ '^[A-Z][A-Z0-9_]{0,15}$'),
  CONSTRAINT stock_adjustments_status_ck CHECK (
    status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'POSTED', 'REJECTED', 'CANCELLED')
  ),
  CONSTRAINT stock_adjustments_status_times_ck CHECK (
    (status = 'DRAFT' AND submitted_at IS NULL AND submitted_by IS NULL AND posted_at IS NULL AND posted_by IS NULL AND cancelled_at IS NULL AND cancelled_by IS NULL)
    OR (status = 'PENDING_APPROVAL' AND submitted_at IS NOT NULL AND submitted_by IS NOT NULL AND approval_request_id IS NOT NULL AND posted_at IS NULL AND posted_by IS NULL AND cancelled_at IS NULL AND cancelled_by IS NULL)
    OR (status IN ('APPROVED', 'REJECTED') AND submitted_at IS NOT NULL AND submitted_by IS NOT NULL AND approval_request_id IS NOT NULL AND posted_at IS NULL AND posted_by IS NULL AND cancelled_at IS NULL AND cancelled_by IS NULL)
    OR (status = 'POSTED' AND submitted_at IS NOT NULL AND submitted_by IS NOT NULL AND approval_request_id IS NOT NULL AND posted_at IS NOT NULL AND posted_by IS NOT NULL AND cancelled_at IS NULL AND cancelled_by IS NULL)
    OR (status = 'CANCELLED' AND submitted_at IS NULL AND submitted_by IS NULL AND posted_at IS NULL AND posted_by IS NULL AND cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL)
  ),
  CONSTRAINT stock_adjustments_branch_fk FOREIGN KEY (company_id, branch_id)
    REFERENCES branches(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_adjustments_warehouse_fk FOREIGN KEY (company_id, branch_id, warehouse_id)
    REFERENCES warehouses(company_id, branch_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_adjustments_reason_fk FOREIGN KEY (company_id, reason_code_id)
    REFERENCES reason_codes(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_adjustments_approval_request_fk FOREIGN KEY (company_id, approval_request_id)
    REFERENCES approval_requests(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_adjustments_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_adjustments_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_adjustments_submitted_by_fk FOREIGN KEY (company_id, submitted_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_adjustments_posted_by_fk FOREIGN KEY (company_id, posted_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_adjustments_cancelled_by_fk FOREIGN KEY (company_id, cancelled_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT
);

CREATE INDEX stock_adjustments_warehouse_created_idx
  ON stock_adjustments (company_id, warehouse_id, created_at DESC, id DESC);
CREATE INDEX stock_adjustments_status_idx
  ON stock_adjustments (company_id, status, created_at DESC, id DESC);

CREATE TABLE stock_adjustment_items (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  stock_adjustment_id uuid NOT NULL,
  line_no integer NOT NULL CHECK (line_no > 0),
  sku_id uuid NOT NULL,
  stock_location_id uuid NOT NULL,
  sku_unit_id uuid NOT NULL,
  quantity_delta numeric(19,4) NOT NULL CHECK (quantity_delta <> 0),
  qty_delta_base numeric(19,4) NOT NULL CHECK (qty_delta_base <> 0),
  reason_code_id uuid,
  note text,
  inventory_posting_id uuid,
  inventory_ledger_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  CONSTRAINT stock_adjustment_items_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT stock_adjustment_items_line_uq UNIQUE (stock_adjustment_id, line_no),
  CONSTRAINT stock_adjustment_items_dimension_uq UNIQUE (stock_adjustment_id, sku_id, stock_location_id),
  CONSTRAINT stock_adjustment_items_ledger_uq UNIQUE (company_id, inventory_ledger_id),
  CONSTRAINT stock_adjustment_items_posting_pair_ck CHECK (
    (inventory_posting_id IS NULL AND inventory_ledger_id IS NULL)
    OR (inventory_posting_id IS NOT NULL AND inventory_ledger_id IS NOT NULL)
  ),
  CONSTRAINT stock_adjustment_items_header_fk FOREIGN KEY (company_id, stock_adjustment_id)
    REFERENCES stock_adjustments(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_adjustment_items_sku_fk FOREIGN KEY (company_id, sku_id)
    REFERENCES product_skus(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_adjustment_items_location_fk FOREIGN KEY (company_id, stock_location_id)
    REFERENCES stock_locations(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_adjustment_items_sku_unit_fk FOREIGN KEY (company_id, sku_unit_id)
    REFERENCES sku_units(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_adjustment_items_reason_fk FOREIGN KEY (company_id, reason_code_id)
    REFERENCES reason_codes(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_adjustment_items_posting_fk FOREIGN KEY (company_id, inventory_posting_id)
    REFERENCES inventory_postings(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_adjustment_items_ledger_fk FOREIGN KEY (company_id, inventory_ledger_id)
    REFERENCES inventory_ledger(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_adjustment_items_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_adjustment_items_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT
);

CREATE INDEX stock_adjustment_items_adjustment_idx
  ON stock_adjustment_items (company_id, stock_adjustment_id, line_no);
CREATE INDEX stock_adjustment_items_sku_idx
  ON stock_adjustment_items (company_id, sku_id);
CREATE INDEX stock_adjustment_items_posting_idx
  ON stock_adjustment_items (company_id, inventory_posting_id)
  WHERE inventory_posting_id IS NOT NULL;

CREATE OR REPLACE FUNCTION enforce_stock_adjustment_update() RETURNS trigger
LANGUAGE plpgsql AS $$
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
  IF OLD.status = 'DRAFT' AND NEW.status NOT IN ('DRAFT', 'PENDING_APPROVAL', 'CANCELLED') THEN
    RAISE EXCEPTION 'invalid stock adjustment transition from DRAFT' USING ERRCODE = '23514';
  ELSIF OLD.status = 'PENDING_APPROVAL' AND NEW.status NOT IN ('PENDING_APPROVAL', 'APPROVED', 'REJECTED') THEN
    RAISE EXCEPTION 'invalid stock adjustment transition from PENDING_APPROVAL' USING ERRCODE = '23514';
  ELSIF OLD.status = 'APPROVED' AND NEW.status NOT IN ('APPROVED', 'POSTED') THEN
    RAISE EXCEPTION 'invalid stock adjustment transition from APPROVED' USING ERRCODE = '23514';
  ELSIF OLD.status IN ('POSTED', 'REJECTED', 'CANCELLED') THEN
    RAISE EXCEPTION 'terminal stock adjustment is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.status <> 'DRAFT' AND (
    NEW.reason_code_id IS DISTINCT FROM OLD.reason_code_id
    OR NEW.notes IS DISTINCT FROM OLD.notes
  ) THEN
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
BEGIN
  SELECT status, warehouse_id INTO parent_status, parent_warehouse
  FROM stock_adjustments
  WHERE company_id = COALESCE(NEW.company_id, OLD.company_id)
    AND id = COALESCE(NEW.stock_adjustment_id, OLD.stock_adjustment_id)
  FOR UPDATE;

  IF TG_OP = 'INSERT' AND parent_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'stock adjustment items are editable only while DRAFT' USING ERRCODE = '23514';
  ELSIF TG_OP = 'DELETE' AND parent_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'stock adjustment items are editable only while DRAFT' USING ERRCODE = '23514';
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.company_id IS DISTINCT FROM NEW.company_id
      OR OLD.stock_adjustment_id IS DISTINCT FROM NEW.stock_adjustment_id
      OR OLD.id IS DISTINCT FROM NEW.id
      OR OLD.line_no IS DISTINCT FROM NEW.line_no
    THEN
      RAISE EXCEPTION 'stock adjustment item identity is immutable' USING ERRCODE = '23514';
    END IF;
    IF parent_status = 'DRAFT' THEN
      IF NEW.inventory_posting_id IS NOT NULL OR NEW.inventory_ledger_id IS NOT NULL THEN
        RAISE EXCEPTION 'draft stock adjustment item cannot reference posting evidence' USING ERRCODE = '23514';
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

CREATE OR REPLACE FUNCTION block_stock_adjustment_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'stock adjustments are never deleted' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER stock_adjustments_no_delete
BEFORE DELETE ON stock_adjustments
FOR EACH ROW EXECUTE FUNCTION block_stock_adjustment_delete();

COMMENT ON TABLE stock_adjustments IS
  'Controlled stock correction document; approval precedes canonical inventory posting.';
COMMENT ON TABLE stock_adjustment_items IS
  'Exact source and base quantities with immutable per-line ledger evidence after posting.';
