CREATE TABLE stock_locations (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid,
  warehouse_id uuid,
  location_type varchar(24) NOT NULL,
  code varchar(48) NOT NULL,
  name varchar(160) NOT NULL,
  sellable boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  deleted_at timestamptz,
  CONSTRAINT stock_locations_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT stock_locations_code_uq UNIQUE (company_id, code),
  CONSTRAINT stock_locations_type_ck CHECK (
    location_type IN ('WAREHOUSE', 'IN_TRANSIT', 'QUARANTINE', 'DAMAGED', 'RETURN_TO_VENDOR')
  ),
  CONSTRAINT stock_locations_warehouse_shape_ck CHECK (
    (location_type = 'WAREHOUSE' AND branch_id IS NOT NULL AND warehouse_id IS NOT NULL)
    OR (location_type <> 'WAREHOUSE' AND warehouse_id IS NULL)
  ),
  CONSTRAINT stock_locations_branch_fk FOREIGN KEY (company_id, branch_id)
    REFERENCES branches(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_locations_warehouse_fk FOREIGN KEY (company_id, branch_id, warehouse_id)
    REFERENCES warehouses(company_id, branch_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_locations_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_locations_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT
);

CREATE INDEX stock_locations_company_type_idx
  ON stock_locations (company_id, location_type);
CREATE INDEX stock_locations_warehouse_idx
  ON stock_locations (company_id, warehouse_id);

CREATE OR REPLACE FUNCTION enforce_stock_location_active_ownership() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.location_type = 'WAREHOUSE' AND NOT EXISTS (
    SELECT 1
    FROM warehouses warehouse
    JOIN branches branch
      ON branch.company_id = warehouse.company_id AND branch.id = warehouse.branch_id
    WHERE warehouse.company_id = NEW.company_id
      AND warehouse.id = NEW.warehouse_id
      AND warehouse.branch_id = NEW.branch_id
      AND warehouse.active = true AND warehouse.deleted_at IS NULL
      AND branch.active = true AND branch.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'warehouse stock location requires active same-company branch and warehouse'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.location_type <> 'WAREHOUSE' AND NEW.branch_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM branches branch
    WHERE branch.company_id = NEW.company_id AND branch.id = NEW.branch_id
      AND branch.active = true AND branch.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'branch-scoped stock location requires an active same-company branch'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER stock_locations_active_ownership_guard
BEFORE INSERT OR UPDATE OF company_id, branch_id, warehouse_id, location_type ON stock_locations
FOR EACH ROW EXECUTE FUNCTION enforce_stock_location_active_ownership();

CREATE TABLE inventory_postings (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reference_type varchar(48) NOT NULL,
  reference_id uuid NOT NULL,
  posting_type varchar(32) NOT NULL,
  idempotency_key varchar(96) NOT NULL,
  correlation_id varchar(96) NOT NULL,
  reversal_of_id uuid,
  posted_by uuid NOT NULL,
  source_system varchar(64),
  external_id varchar(160),
  CONSTRAINT inventory_postings_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT inventory_postings_idempotency_uq UNIQUE (company_id, idempotency_key),
  CONSTRAINT inventory_postings_posting_type_ck CHECK (
    posting_type IN (
      'OPENING_BALANCE', 'STOCK_ADJUSTMENT', 'STOCK_OPNAME',
      'TRANSFER_DISPATCH', 'TRANSFER_RECEIPT', 'PURCHASE_RECEIPT',
      'PURCHASE_RETURN', 'SALE_ISSUE', 'SALES_RETURN', 'WRITE_OFF', 'REVERSAL'
    )
  ),
  CONSTRAINT inventory_postings_reversal_self_ck CHECK (reversal_of_id IS NULL OR reversal_of_id <> id),
  CONSTRAINT inventory_postings_migration_lineage_pair_ck CHECK (
    (source_system IS NULL AND external_id IS NULL)
    OR (source_system IS NOT NULL AND external_id IS NOT NULL)
  ),
  CONSTRAINT inventory_postings_opening_lineage_ck CHECK (
    posting_type <> 'OPENING_BALANCE' OR (source_system IS NOT NULL AND external_id IS NOT NULL)
  ),
  CONSTRAINT inventory_postings_reversal_fk FOREIGN KEY (company_id, reversal_of_id)
    REFERENCES inventory_postings(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT inventory_postings_posted_by_fk FOREIGN KEY (company_id, posted_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX inventory_postings_external_lineage_uq
  ON inventory_postings (company_id, source_system, external_id)
  WHERE source_system IS NOT NULL AND external_id IS NOT NULL;
CREATE INDEX inventory_postings_reference_idx
  ON inventory_postings (company_id, reference_type, reference_id);
CREATE INDEX inventory_postings_occurred_idx
  ON inventory_postings (company_id, occurred_at, id);
CREATE INDEX inventory_postings_correlation_idx
  ON inventory_postings (company_id, correlation_id);
CREATE INDEX inventory_postings_reversal_idx
  ON inventory_postings (company_id, reversal_of_id)
  WHERE reversal_of_id IS NOT NULL;

CREATE OR REPLACE FUNCTION block_inventory_posting_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'inventory_postings are append-only'
    USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER inventory_postings_no_update_delete
BEFORE UPDATE OR DELETE ON inventory_postings
FOR EACH ROW EXECUTE FUNCTION block_inventory_posting_mutation();

CREATE TABLE inventory_ledger (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  inventory_posting_id uuid NOT NULL,
  sequence_no integer NOT NULL CHECK (sequence_no > 0),
  occurred_at timestamptz NOT NULL,
  posted_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  correlation_id varchar(96) NOT NULL,
  sku_id uuid NOT NULL,
  stock_location_id uuid NOT NULL,
  movement_type varchar(32) NOT NULL,
  reason_code_id uuid,
  qty_delta_base numeric(19,4) NOT NULL,
  unit_cost numeric(19,6),
  value_delta numeric(19,2),
  reference_type varchar(48) NOT NULL,
  reference_id uuid NOT NULL,
  reference_line_id uuid,
  CONSTRAINT inventory_ledger_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT inventory_ledger_dimension_id_uq UNIQUE (company_id, sku_id, stock_location_id, id),
  CONSTRAINT inventory_ledger_posting_sequence_uq UNIQUE (inventory_posting_id, sequence_no),
  CONSTRAINT inventory_ledger_qty_nonzero_ck CHECK (qty_delta_base <> 0),
  CONSTRAINT inventory_ledger_cost_nonnegative_ck CHECK (unit_cost IS NULL OR unit_cost >= 0),
  CONSTRAINT inventory_ledger_movement_type_ck CHECK (
    movement_type IN (
      'OPENING_BALANCE', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'OPNAME_VARIANCE',
      'TRANSFER_OUT', 'TRANSFER_IN', 'PURCHASE_RECEIPT', 'PURCHASE_RETURN',
      'SALE_ISSUE', 'SALES_RETURN_SELLABLE', 'SALES_RETURN_DAMAGED',
      'WRITE_OFF', 'REVERSAL'
    )
  ),
  CONSTRAINT inventory_ledger_reason_required_ck CHECK (
    movement_type NOT IN ('ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'OPNAME_VARIANCE', 'WRITE_OFF', 'REVERSAL')
    OR reason_code_id IS NOT NULL
  ),
  CONSTRAINT inventory_ledger_posting_fk FOREIGN KEY (company_id, inventory_posting_id)
    REFERENCES inventory_postings(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT inventory_ledger_sku_fk FOREIGN KEY (company_id, sku_id)
    REFERENCES product_skus(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT inventory_ledger_location_fk FOREIGN KEY (company_id, stock_location_id)
    REFERENCES stock_locations(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT inventory_ledger_reason_fk FOREIGN KEY (company_id, reason_code_id)
    REFERENCES reason_codes(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT inventory_ledger_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX inventory_ledger_source_movement_uq
  ON inventory_ledger (
    company_id, reference_type, reference_id,
    COALESCE(reference_line_id, '00000000-0000-0000-0000-000000000000'::uuid),
    movement_type, stock_location_id, sku_id
  );
CREATE INDEX inventory_ledger_sku_location_time_idx
  ON inventory_ledger (company_id, sku_id, stock_location_id, occurred_at, id);
CREATE INDEX inventory_ledger_location_time_idx
  ON inventory_ledger (company_id, stock_location_id, occurred_at, id);
CREATE INDEX inventory_ledger_reference_idx
  ON inventory_ledger (company_id, reference_type, reference_id);
CREATE INDEX inventory_ledger_correlation_idx
  ON inventory_ledger (company_id, correlation_id);

CREATE OR REPLACE FUNCTION enforce_inventory_ledger_contract() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  posting inventory_postings%ROWTYPE;
BEGIN
  SELECT * INTO posting
  FROM inventory_postings
  WHERE company_id = NEW.company_id AND id = NEW.inventory_posting_id;

  IF posting.id IS NULL
    OR posting.reference_type IS DISTINCT FROM NEW.reference_type
    OR posting.reference_id IS DISTINCT FROM NEW.reference_id
    OR posting.correlation_id IS DISTINCT FROM NEW.correlation_id
  THEN
    RAISE EXCEPTION 'inventory ledger identity must match its posting header'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM product_skus sku
    JOIN stock_locations location ON location.company_id = sku.company_id
      AND location.id = NEW.stock_location_id
    LEFT JOIN warehouses warehouse ON warehouse.company_id = location.company_id
      AND warehouse.id = location.warehouse_id
    LEFT JOIN branches branch ON branch.company_id = location.company_id
      AND branch.id = location.branch_id
    WHERE sku.company_id = NEW.company_id AND sku.id = NEW.sku_id
      AND sku.active = true AND sku.deleted_at IS NULL
      AND location.active = true AND location.deleted_at IS NULL
      AND (location.warehouse_id IS NULL OR (warehouse.active = true AND warehouse.deleted_at IS NULL))
      AND (location.branch_id IS NULL OR (branch.active = true AND branch.deleted_at IS NULL))
  ) THEN
    RAISE EXCEPTION 'inventory movement requires active same-company SKU and stock location'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER inventory_ledger_contract_guard
BEFORE INSERT ON inventory_ledger
FOR EACH ROW EXECUTE FUNCTION enforce_inventory_ledger_contract();

CREATE OR REPLACE FUNCTION block_inventory_ledger_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'inventory_ledger is append-only'
    USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER inventory_ledger_no_update_delete
BEFORE UPDATE OR DELETE ON inventory_ledger
FOR EACH ROW EXECUTE FUNCTION block_inventory_ledger_mutation();

CREATE TABLE stock_balances (
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  sku_id uuid NOT NULL,
  stock_location_id uuid NOT NULL,
  qty_balance numeric(19,4) NOT NULL DEFAULT 0,
  reserved_qty numeric(19,4) NOT NULL DEFAULT 0,
  available_qty numeric(19,4) GENERATED ALWAYS AS (qty_balance - reserved_qty) STORED,
  average_cost numeric(19,6),
  last_ledger_id uuid,
  reconciled_at timestamptz,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  CONSTRAINT stock_balances_pk PRIMARY KEY (company_id, sku_id, stock_location_id),
  CONSTRAINT stock_balances_reserved_nonnegative_ck CHECK (reserved_qty >= 0),
  CONSTRAINT stock_balances_cost_nonnegative_ck CHECK (average_cost IS NULL OR average_cost >= 0),
  CONSTRAINT stock_balances_sku_fk FOREIGN KEY (company_id, sku_id)
    REFERENCES product_skus(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_balances_location_fk FOREIGN KEY (company_id, stock_location_id)
    REFERENCES stock_locations(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_balances_last_ledger_fk FOREIGN KEY (
    company_id, sku_id, stock_location_id, last_ledger_id
  ) REFERENCES inventory_ledger(company_id, sku_id, stock_location_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_balances_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT stock_balances_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT
);

CREATE INDEX stock_balances_location_available_idx
  ON stock_balances (company_id, stock_location_id, available_qty);
CREATE INDEX stock_balances_sku_idx
  ON stock_balances (company_id, sku_id);

CREATE OR REPLACE FUNCTION enforce_stock_balance_version() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  canonical_qty numeric(19,4);
BEGIN
  IF NEW.company_id IS DISTINCT FROM OLD.company_id
    OR NEW.sku_id IS DISTINCT FROM OLD.sku_id
    OR NEW.stock_location_id IS DISTINCT FROM OLD.stock_location_id
  THEN
    RAISE EXCEPTION 'stock balance identity is immutable'
      USING ERRCODE = '23514';
  END IF;
  IF NEW.version_no <> OLD.version_no + 1 THEN
    RAISE EXCEPTION 'stock balance version_no must increment by one'
      USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(sum(ledger.qty_delta_base), 0)::numeric(19,4)
    INTO canonical_qty
  FROM inventory_ledger ledger
  WHERE ledger.company_id = NEW.company_id
    AND ledger.sku_id = NEW.sku_id
    AND ledger.stock_location_id = NEW.stock_location_id;

  IF NEW.qty_balance IS DISTINCT FROM canonical_qty THEN
    RAISE EXCEPTION 'stock balance quantity must equal canonical inventory ledger evidence'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER stock_balances_version_guard
BEFORE UPDATE ON stock_balances
FOR EACH ROW EXECUTE FUNCTION enforce_stock_balance_version();

CREATE OR REPLACE FUNCTION enforce_initial_stock_balance_projection() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  canonical_qty numeric(19,4);
BEGIN
  SELECT COALESCE(sum(ledger.qty_delta_base), 0)::numeric(19,4)
    INTO canonical_qty
  FROM inventory_ledger ledger
  WHERE ledger.company_id = NEW.company_id
    AND ledger.sku_id = NEW.sku_id
    AND ledger.stock_location_id = NEW.stock_location_id;

  IF NEW.qty_balance IS DISTINCT FROM canonical_qty THEN
    RAISE EXCEPTION 'initial stock balance quantity must equal canonical inventory ledger evidence'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER stock_balances_initial_projection_guard
BEFORE INSERT ON stock_balances
FOR EACH ROW EXECUTE FUNCTION enforce_initial_stock_balance_projection();

COMMENT ON TABLE inventory_ledger IS
  'Canonical immutable stock evidence; branch and warehouse ownership resolve through stock_locations.';
COMMENT ON TABLE stock_balances IS
  'Rebuildable projection only; inventory_ledger remains canonical stock truth.';
