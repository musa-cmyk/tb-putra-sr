INSERT INTO permissions (id, code, module, action, description, sensitive, created_by, updated_by)
VALUES
  ('10000000-0000-4000-8000-000000000053', 'inventory.opname.read', 'inventory.opname', 'read', 'Read stock opname sessions in effective warehouse scope', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000054', 'inventory.opname.create', 'inventory.opname', 'create', 'Create and cancel stock opname sessions', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000055', 'inventory.opname.count', 'inventory.opname', 'count', 'Record physical stock counts', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000056', 'inventory.opname.review', 'inventory.opname', 'review', 'Review variance and request approval', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000057', 'inventory.opname.post', 'inventory.opname', 'post', 'Post approved stock opname variance', true, NULL, NULL)
ON CONFLICT (code) DO UPDATE SET
  module = EXCLUDED.module,
  action = EXCLUDED.action,
  description = EXCLUDED.description,
  sensitive = EXCLUDED.sensitive,
  updated_at = now(),
  version_no = permissions.version_no + 1;

CREATE TABLE stock_opnames (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  document_no varchar(64) NOT NULL,
  reason_code_id uuid NOT NULL,
  notes text,
  status varchar(24) NOT NULL DEFAULT 'DRAFT',
  count_mode varchar(16) NOT NULL DEFAULT 'SELECTED',
  freeze_movement boolean NOT NULL DEFAULT false,
  snapshot_at timestamptz NOT NULL,
  started_at timestamptz NOT NULL,
  submitted_at timestamptz,
  submitted_by uuid,
  approval_request_id uuid,
  approved_at timestamptz,
  approved_by uuid,
  completed_at timestamptz,
  inventory_posting_id uuid,
  cancelled_at timestamptz,
  cancelled_by uuid,
  correlation_id varchar(96) NOT NULL,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  CONSTRAINT stock_opnames_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT stock_opnames_document_no_uq UNIQUE (company_id, document_no),
  CONSTRAINT stock_opnames_approval_request_uq UNIQUE (company_id, approval_request_id),
  CONSTRAINT stock_opnames_inventory_posting_uq UNIQUE (company_id, inventory_posting_id),
  CONSTRAINT stock_opnames_count_mode_ck CHECK (count_mode = 'SELECTED'),
  CONSTRAINT stock_opnames_status_ck CHECK (
    status IN ('DRAFT', 'COUNTING', 'REVIEW', 'PENDING_APPROVAL', 'APPROVED', 'POSTED', 'CANCELLED')
  ),
  CONSTRAINT stock_opnames_status_times_ck CHECK (
    (status IN ('DRAFT', 'COUNTING', 'REVIEW') AND submitted_at IS NULL AND submitted_by IS NULL AND approval_request_id IS NULL AND approved_at IS NULL AND approved_by IS NULL AND completed_at IS NULL AND inventory_posting_id IS NULL AND cancelled_at IS NULL AND cancelled_by IS NULL)
    OR (status = 'PENDING_APPROVAL' AND submitted_at IS NOT NULL AND submitted_by IS NOT NULL AND approval_request_id IS NOT NULL AND approved_at IS NULL AND approved_by IS NULL AND completed_at IS NULL AND inventory_posting_id IS NULL AND cancelled_at IS NULL AND cancelled_by IS NULL)
    OR (status = 'APPROVED' AND submitted_at IS NOT NULL AND submitted_by IS NOT NULL AND approval_request_id IS NOT NULL AND approved_at IS NOT NULL AND approved_by IS NOT NULL AND completed_at IS NULL AND inventory_posting_id IS NULL AND cancelled_at IS NULL AND cancelled_by IS NULL)
    OR (status = 'POSTED' AND submitted_at IS NOT NULL AND submitted_by IS NOT NULL AND approval_request_id IS NOT NULL AND approved_at IS NOT NULL AND approved_by IS NOT NULL AND completed_at IS NOT NULL AND cancelled_at IS NULL AND cancelled_by IS NULL)
    OR (status = 'CANCELLED' AND completed_at IS NULL AND inventory_posting_id IS NULL AND cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL)
  ),
  CONSTRAINT stock_opnames_branch_fk FOREIGN KEY (company_id, branch_id)
    REFERENCES branches(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_opnames_warehouse_fk FOREIGN KEY (company_id, branch_id, warehouse_id)
    REFERENCES warehouses(company_id, branch_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_opnames_reason_fk FOREIGN KEY (company_id, reason_code_id)
    REFERENCES reason_codes(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_opnames_approval_request_fk FOREIGN KEY (company_id, approval_request_id)
    REFERENCES approval_requests(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_opnames_inventory_posting_fk FOREIGN KEY (company_id, inventory_posting_id)
    REFERENCES inventory_postings(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_opnames_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_opnames_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_opnames_submitted_by_fk FOREIGN KEY (company_id, submitted_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_opnames_approved_by_fk FOREIGN KEY (company_id, approved_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_opnames_cancelled_by_fk FOREIGN KEY (company_id, cancelled_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT
);

CREATE INDEX stock_opnames_warehouse_status_idx
  ON stock_opnames (company_id, warehouse_id, status, started_at DESC, id DESC);
CREATE INDEX stock_opnames_started_idx ON stock_opnames (company_id, started_at DESC, id DESC);
CREATE UNIQUE INDEX stock_opnames_active_freeze_uq
  ON stock_opnames (company_id, warehouse_id)
  WHERE freeze_movement = true AND status IN ('DRAFT', 'COUNTING', 'REVIEW', 'PENDING_APPROVAL', 'APPROVED');

CREATE TABLE stock_opname_items (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  stock_opname_id uuid NOT NULL,
  line_no integer NOT NULL CHECK (line_no > 0),
  sku_id uuid NOT NULL,
  stock_location_id uuid NOT NULL,
  sku_unit_id uuid NOT NULL,
  system_qty_base numeric(19,4) NOT NULL,
  system_balance_version integer NOT NULL CHECK (system_balance_version >= 0),
  snapshot_last_ledger_id uuid,
  counted_qty_base numeric(19,4) CHECK (counted_qty_base >= 0),
  variance_qty_base numeric(19,4) GENERATED ALWAYS AS (
    CASE WHEN counted_qty_base IS NULL THEN NULL ELSE counted_qty_base - system_qty_base END
  ) STORED,
  reason_code_id uuid,
  note text,
  inventory_ledger_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  CONSTRAINT stock_opname_items_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT stock_opname_items_line_uq UNIQUE (stock_opname_id, line_no),
  CONSTRAINT stock_opname_items_dimension_uq UNIQUE (stock_opname_id, sku_id, stock_location_id),
  CONSTRAINT stock_opname_items_ledger_uq UNIQUE (company_id, inventory_ledger_id),
  CONSTRAINT stock_opname_items_header_fk FOREIGN KEY (company_id, stock_opname_id)
    REFERENCES stock_opnames(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_opname_items_sku_fk FOREIGN KEY (company_id, sku_id)
    REFERENCES product_skus(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_opname_items_location_fk FOREIGN KEY (company_id, stock_location_id)
    REFERENCES stock_locations(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_opname_items_sku_unit_fk FOREIGN KEY (company_id, sku_unit_id)
    REFERENCES sku_units(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_opname_items_snapshot_ledger_fk FOREIGN KEY (
    company_id, sku_id, stock_location_id, snapshot_last_ledger_id
  ) REFERENCES inventory_ledger(company_id, sku_id, stock_location_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_opname_items_reason_fk FOREIGN KEY (company_id, reason_code_id)
    REFERENCES reason_codes(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_opname_items_ledger_fk FOREIGN KEY (company_id, inventory_ledger_id)
    REFERENCES inventory_ledger(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_opname_items_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_opname_items_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT
);

CREATE INDEX stock_opname_items_opname_idx
  ON stock_opname_items (company_id, stock_opname_id, line_no);
CREATE INDEX stock_opname_items_sku_idx ON stock_opname_items (company_id, sku_id);

CREATE OR REPLACE FUNCTION enforce_stock_opname_update() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  linked_approval_status varchar(24);
BEGIN
  IF NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.document_no IS DISTINCT FROM OLD.document_no OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
    OR NEW.warehouse_id IS DISTINCT FROM OLD.warehouse_id OR NEW.count_mode IS DISTINCT FROM OLD.count_mode
    OR NEW.freeze_movement IS DISTINCT FROM OLD.freeze_movement OR NEW.snapshot_at IS DISTINCT FROM OLD.snapshot_at
    OR NEW.started_at IS DISTINCT FROM OLD.started_at OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
  THEN
    RAISE EXCEPTION 'stock opname identity and snapshot are immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.version_no <> OLD.version_no + 1 THEN
    RAISE EXCEPTION 'stock opname version_no must increment by one' USING ERRCODE = '23514';
  END IF;
  IF OLD.approval_request_id IS NOT NULL THEN
    SELECT status INTO linked_approval_status FROM approval_requests
    WHERE company_id = OLD.company_id AND id = OLD.approval_request_id;
  END IF;
  IF OLD.status = 'DRAFT' AND NEW.status NOT IN ('DRAFT', 'COUNTING', 'PENDING_APPROVAL', 'CANCELLED') THEN
    RAISE EXCEPTION 'invalid stock opname transition from DRAFT' USING ERRCODE = '23514';
  ELSIF OLD.status = 'COUNTING' AND NEW.status NOT IN ('COUNTING', 'REVIEW', 'PENDING_APPROVAL', 'CANCELLED') THEN
    RAISE EXCEPTION 'invalid stock opname transition from COUNTING' USING ERRCODE = '23514';
  ELSIF OLD.status = 'REVIEW' AND NEW.status NOT IN ('REVIEW', 'PENDING_APPROVAL', 'APPROVED', 'CANCELLED') THEN
    RAISE EXCEPTION 'invalid stock opname transition from REVIEW' USING ERRCODE = '23514';
  ELSIF OLD.status = 'PENDING_APPROVAL' AND NEW.status NOT IN ('PENDING_APPROVAL', 'APPROVED', 'CANCELLED') THEN
    RAISE EXCEPTION 'invalid stock opname transition from PENDING_APPROVAL' USING ERRCODE = '23514';
  ELSIF OLD.status = 'APPROVED' AND NEW.status NOT IN ('APPROVED', 'POSTED') THEN
    RAISE EXCEPTION 'invalid stock opname transition from APPROVED' USING ERRCODE = '23514';
  ELSIF OLD.status IN ('POSTED', 'CANCELLED') THEN
    RAISE EXCEPTION 'terminal stock opname is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'PENDING_APPROVAL' AND NEW.status = 'CANCELLED'
    AND linked_approval_status NOT IN ('REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED') THEN
    RAISE EXCEPTION 'pending stock opname may be cancelled only after terminal non-approval' USING ERRCODE = '23514';
  END IF;
  IF OLD.status NOT IN ('DRAFT', 'COUNTING', 'REVIEW') AND (
    NEW.reason_code_id IS DISTINCT FROM OLD.reason_code_id OR NEW.notes IS DISTINCT FROM OLD.notes
  ) AND NOT (OLD.status = 'PENDING_APPROVAL' AND linked_approval_status IN ('REJECTED', 'RETURNED')) THEN
    RAISE EXCEPTION 'submitted stock opname content is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER stock_opnames_update_guard
BEFORE UPDATE ON stock_opnames
FOR EACH ROW EXECUTE FUNCTION enforce_stock_opname_update();

CREATE OR REPLACE FUNCTION enforce_stock_opname_item_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_status varchar(24);
  parent_warehouse uuid;
  parent_editable boolean;
BEGIN
  SELECT opname.status, opname.warehouse_id,
    opname.status IN ('DRAFT', 'COUNTING', 'REVIEW') OR (
      opname.status = 'PENDING_APPROVAL' AND request.status IN ('REJECTED', 'RETURNED')
    )
  INTO parent_status, parent_warehouse, parent_editable
  FROM stock_opnames opname
  LEFT JOIN approval_requests request
    ON request.company_id = opname.company_id AND request.id = opname.approval_request_id
  WHERE opname.company_id = COALESCE(NEW.company_id, OLD.company_id)
    AND opname.id = COALESCE(NEW.stock_opname_id, OLD.stock_opname_id)
  FOR UPDATE OF opname;

  IF TG_OP IN ('INSERT', 'DELETE') AND NOT parent_editable THEN
    RAISE EXCEPTION 'stock opname items are not editable in the current workflow state' USING ERRCODE = '23514';
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.company_id IS DISTINCT FROM NEW.company_id OR OLD.stock_opname_id IS DISTINCT FROM NEW.stock_opname_id
      OR OLD.id IS DISTINCT FROM NEW.id OR OLD.line_no IS DISTINCT FROM NEW.line_no
      OR OLD.sku_id IS DISTINCT FROM NEW.sku_id OR OLD.stock_location_id IS DISTINCT FROM NEW.stock_location_id
      OR OLD.sku_unit_id IS DISTINCT FROM NEW.sku_unit_id OR OLD.system_qty_base IS DISTINCT FROM NEW.system_qty_base
      OR OLD.system_balance_version IS DISTINCT FROM NEW.system_balance_version
      OR OLD.snapshot_last_ledger_id IS DISTINCT FROM NEW.snapshot_last_ledger_id
    THEN
      RAISE EXCEPTION 'stock opname line identity and snapshot are immutable' USING ERRCODE = '23514';
    END IF;
    IF parent_editable THEN
      IF NEW.inventory_ledger_id IS NOT NULL THEN
        RAISE EXCEPTION 'editable stock opname line cannot reference ledger evidence' USING ERRCODE = '23514';
      END IF;
    ELSIF parent_status = 'APPROVED' THEN
      IF NEW.counted_qty_base IS DISTINCT FROM OLD.counted_qty_base
        OR NEW.reason_code_id IS DISTINCT FROM OLD.reason_code_id OR NEW.note IS DISTINCT FROM OLD.note
        OR OLD.inventory_ledger_id IS NOT NULL OR NEW.inventory_ledger_id IS NULL
      THEN
        RAISE EXCEPTION 'approved stock opname line permits ledger evidence only' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'submitted stock opname items are immutable' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_OP <> 'DELETE' AND NOT EXISTS (
    SELECT 1 FROM stock_locations location
    WHERE location.company_id = NEW.company_id AND location.id = NEW.stock_location_id
      AND location.warehouse_id = parent_warehouse AND location.location_type = 'WAREHOUSE'
      AND location.active = true AND location.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'stock opname location must belong to the header warehouse' USING ERRCODE = '23514';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER stock_opname_items_mutation_guard
BEFORE INSERT OR UPDATE OR DELETE ON stock_opname_items
FOR EACH ROW EXECUTE FUNCTION enforce_stock_opname_item_mutation();

CREATE OR REPLACE FUNCTION block_stock_opname_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'stock opnames are never deleted' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER stock_opnames_no_delete
BEFORE DELETE ON stock_opnames
FOR EACH ROW EXECUTE FUNCTION block_stock_opname_delete();

COMMENT ON TABLE stock_opnames IS
  'Physical stock count snapshot; approval is separate and stock changes only at canonical posting.';
COMMENT ON TABLE stock_opname_items IS
  'Immutable system snapshot plus versioned physical count and variance evidence.';
