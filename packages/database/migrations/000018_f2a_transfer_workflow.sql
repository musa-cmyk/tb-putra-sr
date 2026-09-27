INSERT INTO permissions (id, code, module, action, description, sensitive, created_by, updated_by)
VALUES
  ('10000000-0000-4000-8000-000000000058', 'transfer.read', 'inventory.transfer', 'read', 'Read warehouse transfers in effective scope', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000059', 'transfer.create', 'inventory.transfer', 'create', 'Create warehouse transfer drafts', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000060', 'transfer.update', 'inventory.transfer', 'update', 'Update editable warehouse transfer drafts', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000061', 'transfer.request', 'inventory.transfer', 'request', 'Request warehouse transfer approval', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000062', 'transfer.dispatch', 'inventory.transfer', 'dispatch', 'Dispatch approved warehouse transfers', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000063', 'transfer.receive', 'inventory.transfer', 'receive', 'Receive in-transit warehouse transfers', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000064', 'transfer.discrepancy.resolve', 'inventory.transfer', 'discrepancy.resolve', 'Raise and resolve warehouse transfer discrepancies', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000065', 'transfer.complete', 'inventory.transfer', 'complete', 'Complete reconciled warehouse transfers', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000066', 'transfer.cancel', 'inventory.transfer', 'cancel', 'Cancel unshipped warehouse transfers', true, NULL, NULL)
ON CONFLICT (code) DO UPDATE SET module=EXCLUDED.module, action=EXCLUDED.action,
  description=EXCLUDED.description, sensitive=EXCLUDED.sensitive, updated_at=now(),
  version_no=permissions.version_no+1;

ALTER TABLE inventory_postings DROP CONSTRAINT inventory_postings_posting_type_ck;
ALTER TABLE inventory_postings ADD CONSTRAINT inventory_postings_posting_type_ck CHECK (
  posting_type IN (
    'OPENING_BALANCE','STOCK_ADJUSTMENT','STOCK_OPNAME','TRANSFER_DISPATCH',
    'TRANSFER_RECEIPT','TRANSFER_DISCREPANCY','PURCHASE_RECEIPT','PURCHASE_RETURN',
    'SALE_ISSUE','SALES_RETURN','WRITE_OFF','REVERSAL'
  )
);

CREATE OR REPLACE FUNCTION enforce_transfer_posting_zero_sum() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE posting_id uuid; posting_company uuid; posting_kind varchar(32);
  out_count integer; in_count integer; net numeric(19,4);
BEGIN
  IF TG_TABLE_NAME='inventory_postings' THEN posting_id:=NEW.id;
  ELSE posting_id:=NEW.inventory_posting_id; END IF;
  posting_company:=NEW.company_id;
  SELECT posting_type INTO posting_kind FROM inventory_postings
  WHERE company_id=posting_company AND id=posting_id;
  IF posting_kind IN('TRANSFER_DISPATCH','TRANSFER_RECEIPT') THEN
    SELECT count(*) FILTER(WHERE movement_type='TRANSFER_OUT'),
      count(*) FILTER(WHERE movement_type='TRANSFER_IN'),COALESCE(sum(qty_delta_base),0)
      INTO out_count,in_count,net FROM inventory_ledger
      WHERE company_id=posting_company AND inventory_posting_id=posting_id;
    IF out_count=0 OR out_count<>in_count OR net<>0 THEN
      RAISE EXCEPTION 'ordinary transfer posting must contain exact zero-sum movement pairs'
        USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER inventory_postings_transfer_zero_sum_guard
AFTER INSERT ON inventory_postings DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION enforce_transfer_posting_zero_sum();
CREATE CONSTRAINT TRIGGER inventory_ledger_transfer_zero_sum_guard
AFTER INSERT ON inventory_ledger DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION enforce_transfer_posting_zero_sum();

CREATE TABLE stock_transfers (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  source_branch_id uuid NOT NULL,
  source_warehouse_id uuid NOT NULL,
  destination_branch_id uuid NOT NULL,
  destination_warehouse_id uuid NOT NULL,
  document_no varchar(64) NOT NULL,
  reason_code_id uuid NOT NULL,
  notes text,
  status varchar(24) NOT NULL DEFAULT 'DRAFT',
  approval_request_id uuid,
  requested_at timestamptz,
  requested_by uuid,
  approved_at timestamptz,
  approved_by uuid,
  completed_at timestamptz,
  completed_by uuid,
  cancelled_at timestamptz,
  cancelled_by uuid,
  correlation_id varchar(96) NOT NULL,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  CONSTRAINT stock_transfers_company_id_id_uq UNIQUE(company_id,id),
  CONSTRAINT stock_transfers_document_no_uq UNIQUE(company_id,document_no),
  CONSTRAINT stock_transfers_approval_uq UNIQUE(company_id,approval_request_id),
  CONSTRAINT stock_transfers_distinct_warehouse_ck CHECK(source_warehouse_id<>destination_warehouse_id),
  CONSTRAINT stock_transfers_status_ck CHECK(status IN(
    'DRAFT','REQUESTED','APPROVED','PICKING','SHIPPED','IN_TRANSIT',
    'PARTIAL_RECEIVED','RECEIVED','COMPLETED','CANCELLED'
  )),
  CONSTRAINT stock_transfers_status_times_ck CHECK(
    (status='DRAFT' AND approval_request_id IS NULL AND requested_at IS NULL AND requested_by IS NULL
      AND approved_at IS NULL AND approved_by IS NULL AND completed_at IS NULL AND completed_by IS NULL
      AND cancelled_at IS NULL AND cancelled_by IS NULL)
    OR (status='REQUESTED' AND approval_request_id IS NOT NULL AND requested_at IS NOT NULL
      AND requested_by IS NOT NULL AND approved_at IS NULL AND approved_by IS NULL
      AND completed_at IS NULL AND completed_by IS NULL AND cancelled_at IS NULL AND cancelled_by IS NULL)
    OR (status IN('APPROVED','PICKING','SHIPPED','IN_TRANSIT','PARTIAL_RECEIVED','RECEIVED')
      AND approval_request_id IS NOT NULL AND requested_at IS NOT NULL AND requested_by IS NOT NULL
      AND approved_at IS NOT NULL AND approved_by IS NOT NULL AND completed_at IS NULL
      AND completed_by IS NULL AND cancelled_at IS NULL AND cancelled_by IS NULL)
    OR (status='COMPLETED' AND approval_request_id IS NOT NULL AND approved_at IS NOT NULL
      AND approved_by IS NOT NULL AND completed_at IS NOT NULL AND completed_by IS NOT NULL
      AND cancelled_at IS NULL AND cancelled_by IS NULL)
    OR (status='CANCELLED' AND completed_at IS NULL AND completed_by IS NULL
      AND cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL)
  ),
  CONSTRAINT stock_transfers_source_fk FOREIGN KEY(company_id,source_branch_id,source_warehouse_id)
    REFERENCES warehouses(company_id,branch_id,id) ON DELETE RESTRICT,
  CONSTRAINT stock_transfers_destination_fk FOREIGN KEY(company_id,destination_branch_id,destination_warehouse_id)
    REFERENCES warehouses(company_id,branch_id,id) ON DELETE RESTRICT,
  CONSTRAINT stock_transfers_reason_fk FOREIGN KEY(company_id,reason_code_id)
    REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT stock_transfers_approval_fk FOREIGN KEY(company_id,approval_request_id)
    REFERENCES approval_requests(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT stock_transfers_created_by_fk FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT stock_transfers_updated_by_fk FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT stock_transfers_requested_by_fk FOREIGN KEY(company_id,requested_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT stock_transfers_approved_by_fk FOREIGN KEY(company_id,approved_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT stock_transfers_completed_by_fk FOREIGN KEY(company_id,completed_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT stock_transfers_cancelled_by_fk FOREIGN KEY(company_id,cancelled_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX stock_transfers_source_status_idx ON stock_transfers(company_id,source_warehouse_id,status,created_at DESC,id DESC);
CREATE INDEX stock_transfers_destination_status_idx ON stock_transfers(company_id,destination_warehouse_id,status,created_at DESC,id DESC);

CREATE TABLE stock_transfer_items (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  stock_transfer_id uuid NOT NULL,
  line_no integer NOT NULL CHECK(line_no>0),
  sku_id uuid NOT NULL,
  sku_unit_id uuid NOT NULL,
  source_stock_location_id uuid NOT NULL,
  destination_stock_location_id uuid NOT NULL,
  quantity numeric(19,4) NOT NULL CHECK(quantity>0),
  requested_qty_base numeric(19,4) NOT NULL CHECK(requested_qty_base>0),
  shipped_qty_base numeric(19,4) NOT NULL DEFAULT 0 CHECK(shipped_qty_base>=0 AND shipped_qty_base<=requested_qty_base),
  received_qty_base numeric(19,4) NOT NULL DEFAULT 0 CHECK(received_qty_base>=0),
  accounted_qty_base numeric(19,4) NOT NULL DEFAULT 0 CHECK(accounted_qty_base>=0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  CONSTRAINT stock_transfer_items_company_id_id_uq UNIQUE(company_id,id),
  CONSTRAINT stock_transfer_items_line_uq UNIQUE(stock_transfer_id,line_no),
  CONSTRAINT stock_transfer_items_dimension_uq UNIQUE(stock_transfer_id,sku_id,source_stock_location_id,destination_stock_location_id),
  CONSTRAINT stock_transfer_items_header_fk FOREIGN KEY(company_id,stock_transfer_id) REFERENCES stock_transfers(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT stock_transfer_items_sku_fk FOREIGN KEY(company_id,sku_id) REFERENCES product_skus(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT stock_transfer_items_sku_unit_fk FOREIGN KEY(company_id,sku_unit_id) REFERENCES sku_units(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT stock_transfer_items_source_location_fk FOREIGN KEY(company_id,source_stock_location_id) REFERENCES stock_locations(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT stock_transfer_items_destination_location_fk FOREIGN KEY(company_id,destination_stock_location_id) REFERENCES stock_locations(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT stock_transfer_items_created_by_fk FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT stock_transfer_items_updated_by_fk FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);

CREATE TABLE stock_reservations (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  stock_transfer_id uuid NOT NULL,
  stock_transfer_item_id uuid NOT NULL,
  sku_id uuid NOT NULL,
  stock_location_id uuid NOT NULL,
  quantity_reserved_base numeric(19,4) NOT NULL CHECK(quantity_reserved_base>0),
  quantity_consumed_base numeric(19,4) NOT NULL DEFAULT 0 CHECK(quantity_consumed_base>=0 AND quantity_consumed_base<=quantity_reserved_base),
  status varchar(16) NOT NULL DEFAULT 'ACTIVE' CHECK(status IN('ACTIVE','PARTIAL','CONSUMED','RELEASED','CANCELLED')),
  released_at timestamptz,
  released_by uuid,
  version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  CONSTRAINT stock_reservations_company_id_id_uq UNIQUE(company_id,id),
  CONSTRAINT stock_reservations_transfer_line_uq UNIQUE(stock_transfer_item_id),
  CONSTRAINT stock_reservations_transfer_fk FOREIGN KEY(company_id,stock_transfer_id) REFERENCES stock_transfers(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT stock_reservations_transfer_item_fk FOREIGN KEY(company_id,stock_transfer_item_id) REFERENCES stock_transfer_items(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT stock_reservations_balance_fk FOREIGN KEY(company_id,sku_id,stock_location_id) REFERENCES stock_balances(company_id,sku_id,stock_location_id) ON DELETE RESTRICT,
  CONSTRAINT stock_reservations_created_by_fk FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT stock_reservations_updated_by_fk FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT stock_reservations_released_by_fk FOREIGN KEY(company_id,released_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX stock_reservations_active_idx ON stock_reservations(company_id,sku_id,stock_location_id) WHERE status IN('ACTIVE','PARTIAL');

CREATE TABLE transfer_dispatches (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  stock_transfer_id uuid NOT NULL,
  dispatch_no varchar(64) NOT NULL,
  dispatched_at timestamptz NOT NULL,
  dispatched_by uuid NOT NULL,
  inventory_posting_id uuid NOT NULL,
  is_final boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transfer_dispatches_company_id_id_uq UNIQUE(company_id,id),
  CONSTRAINT transfer_dispatches_no_uq UNIQUE(company_id,dispatch_no),
  CONSTRAINT transfer_dispatches_posting_uq UNIQUE(company_id,inventory_posting_id),
  CONSTRAINT transfer_dispatches_transfer_fk FOREIGN KEY(company_id,stock_transfer_id) REFERENCES stock_transfers(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_dispatches_posting_fk FOREIGN KEY(company_id,inventory_posting_id) REFERENCES inventory_postings(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_dispatches_actor_fk FOREIGN KEY(company_id,dispatched_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE TABLE transfer_dispatch_items (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  transfer_dispatch_id uuid NOT NULL,
  stock_transfer_item_id uuid NOT NULL,
  quantity_base numeric(19,4) NOT NULL CHECK(quantity_base>0),
  source_ledger_id uuid NOT NULL,
  transit_ledger_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transfer_dispatch_items_company_id_id_uq UNIQUE(company_id,id),
  CONSTRAINT transfer_dispatch_items_event_line_uq UNIQUE(transfer_dispatch_id,stock_transfer_item_id),
  CONSTRAINT transfer_dispatch_items_source_ledger_uq UNIQUE(company_id,source_ledger_id),
  CONSTRAINT transfer_dispatch_items_transit_ledger_uq UNIQUE(company_id,transit_ledger_id),
  CONSTRAINT transfer_dispatch_items_header_fk FOREIGN KEY(company_id,transfer_dispatch_id) REFERENCES transfer_dispatches(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_dispatch_items_transfer_item_fk FOREIGN KEY(company_id,stock_transfer_item_id) REFERENCES stock_transfer_items(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_dispatch_items_source_ledger_fk FOREIGN KEY(company_id,source_ledger_id) REFERENCES inventory_ledger(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_dispatch_items_transit_ledger_fk FOREIGN KEY(company_id,transit_ledger_id) REFERENCES inventory_ledger(company_id,id) ON DELETE RESTRICT
);

CREATE TABLE transfer_receipts (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  stock_transfer_id uuid NOT NULL,
  receipt_no varchar(64) NOT NULL,
  received_at timestamptz NOT NULL,
  received_by uuid NOT NULL,
  inventory_posting_id uuid,
  is_final boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transfer_receipts_company_id_id_uq UNIQUE(company_id,id),
  CONSTRAINT transfer_receipts_no_uq UNIQUE(company_id,receipt_no),
  CONSTRAINT transfer_receipts_posting_uq UNIQUE(company_id,inventory_posting_id),
  CONSTRAINT transfer_receipts_transfer_fk FOREIGN KEY(company_id,stock_transfer_id) REFERENCES stock_transfers(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_receipts_posting_fk FOREIGN KEY(company_id,inventory_posting_id) REFERENCES inventory_postings(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_receipts_actor_fk FOREIGN KEY(company_id,received_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE TABLE transfer_receipt_items (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  transfer_receipt_id uuid NOT NULL,
  stock_transfer_item_id uuid NOT NULL,
  accepted_qty_base numeric(19,4) NOT NULL DEFAULT 0 CHECK(accepted_qty_base>=0),
  damaged_qty_base numeric(19,4) NOT NULL DEFAULT 0 CHECK(damaged_qty_base>=0),
  rejected_qty_base numeric(19,4) NOT NULL DEFAULT 0 CHECK(rejected_qty_base>=0),
  shortage_qty_base numeric(19,4) NOT NULL DEFAULT 0 CHECK(shortage_qty_base>=0),
  overage_qty_base numeric(19,4) NOT NULL DEFAULT 0 CHECK(overage_qty_base>=0),
  destination_stock_location_id uuid,
  quarantine_stock_location_id uuid,
  transit_ledger_id uuid,
  custody_ledger_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transfer_receipt_items_company_id_id_uq UNIQUE(company_id,id),
  CONSTRAINT transfer_receipt_items_event_line_uq UNIQUE(transfer_receipt_id,stock_transfer_item_id),
  CONSTRAINT transfer_receipt_items_nonzero_ck CHECK(accepted_qty_base+damaged_qty_base+rejected_qty_base+shortage_qty_base+overage_qty_base>0),
  CONSTRAINT transfer_receipt_items_header_fk FOREIGN KEY(company_id,transfer_receipt_id) REFERENCES transfer_receipts(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_receipt_items_transfer_item_fk FOREIGN KEY(company_id,stock_transfer_item_id) REFERENCES stock_transfer_items(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_receipt_items_destination_fk FOREIGN KEY(company_id,destination_stock_location_id) REFERENCES stock_locations(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_receipt_items_quarantine_fk FOREIGN KEY(company_id,quarantine_stock_location_id) REFERENCES stock_locations(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_receipt_items_transit_ledger_fk FOREIGN KEY(company_id,transit_ledger_id) REFERENCES inventory_ledger(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_receipt_items_custody_ledger_fk FOREIGN KEY(company_id,custody_ledger_id) REFERENCES inventory_ledger(company_id,id) ON DELETE RESTRICT
);

CREATE TABLE transfer_discrepancies (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  stock_transfer_id uuid NOT NULL,
  stock_transfer_item_id uuid NOT NULL,
  transfer_receipt_item_id uuid,
  category varchar(24) NOT NULL CHECK(category IN('SHORT_RECEIPT','OVER_RECEIPT','DAMAGED','REJECTED','WRONG_ITEM','OTHER')),
  quantity_base numeric(19,4) NOT NULL CHECK(quantity_base>0),
  reason_code_id uuid NOT NULL,
  notes text,
  status varchar(16) NOT NULL DEFAULT 'OPEN' CHECK(status IN('OPEN','PENDING_APPROVAL','RESOLVED')),
  approval_request_id uuid,
  version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  resolved_at timestamptz,
  resolved_by uuid,
  CONSTRAINT transfer_discrepancies_company_id_id_uq UNIQUE(company_id,id),
  CONSTRAINT transfer_discrepancies_approval_uq UNIQUE(company_id,approval_request_id),
  CONSTRAINT transfer_discrepancies_transfer_fk FOREIGN KEY(company_id,stock_transfer_id) REFERENCES stock_transfers(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_discrepancies_item_fk FOREIGN KEY(company_id,stock_transfer_item_id) REFERENCES stock_transfer_items(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_discrepancies_receipt_item_fk FOREIGN KEY(company_id,transfer_receipt_item_id) REFERENCES transfer_receipt_items(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_discrepancies_reason_fk FOREIGN KEY(company_id,reason_code_id) REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_discrepancies_approval_fk FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_discrepancies_created_by_fk FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_discrepancies_resolved_by_fk FOREIGN KEY(company_id,resolved_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX transfer_discrepancies_transfer_status_idx ON transfer_discrepancies(company_id,stock_transfer_id,status);

CREATE TABLE transfer_discrepancy_resolutions (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  transfer_discrepancy_id uuid NOT NULL,
  approval_request_id uuid NOT NULL,
  resolution_code varchar(32) NOT NULL,
  quantity_base numeric(19,4) NOT NULL CHECK(quantity_base>0),
  inventory_posting_id uuid,
  resolved_at timestamptz NOT NULL,
  resolved_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transfer_discrepancy_resolutions_company_id_id_uq UNIQUE(company_id,id),
  CONSTRAINT transfer_discrepancy_resolutions_discrepancy_uq UNIQUE(transfer_discrepancy_id),
  CONSTRAINT transfer_discrepancy_resolutions_approval_uq UNIQUE(company_id,approval_request_id),
  CONSTRAINT transfer_discrepancy_resolutions_discrepancy_fk FOREIGN KEY(company_id,transfer_discrepancy_id) REFERENCES transfer_discrepancies(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_discrepancy_resolutions_approval_fk FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_discrepancy_resolutions_posting_fk FOREIGN KEY(company_id,inventory_posting_id) REFERENCES inventory_postings(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT transfer_discrepancy_resolutions_actor_fk FOREIGN KEY(company_id,resolved_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);

CREATE OR REPLACE FUNCTION enforce_stock_transfer_item_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_status varchar(24); approval_status varchar(24);
BEGIN
  SELECT transfer.status,request.status INTO parent_status,approval_status
  FROM stock_transfers transfer LEFT JOIN approval_requests request
    ON request.company_id=transfer.company_id AND request.id=transfer.approval_request_id
  WHERE transfer.company_id=COALESCE(NEW.company_id,OLD.company_id)
    AND transfer.id=COALESCE(NEW.stock_transfer_id,OLD.stock_transfer_id)
  FOR UPDATE OF transfer;
  IF TG_OP IN('INSERT','DELETE') AND NOT(parent_status='DRAFT' OR (parent_status='REQUESTED' AND approval_status='RETURNED')) THEN
    RAISE EXCEPTION 'stock transfer items are not editable in the current workflow state' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.company_id IS DISTINCT FROM NEW.company_id OR OLD.id IS DISTINCT FROM NEW.id
      OR OLD.stock_transfer_id IS DISTINCT FROM NEW.stock_transfer_id OR OLD.line_no IS DISTINCT FROM NEW.line_no
      OR OLD.sku_id IS DISTINCT FROM NEW.sku_id OR OLD.sku_unit_id IS DISTINCT FROM NEW.sku_unit_id
      OR OLD.source_stock_location_id IS DISTINCT FROM NEW.source_stock_location_id
      OR OLD.destination_stock_location_id IS DISTINCT FROM NEW.destination_stock_location_id
      OR OLD.quantity IS DISTINCT FROM NEW.quantity OR OLD.requested_qty_base IS DISTINCT FROM NEW.requested_qty_base
    THEN
      IF NOT(parent_status='DRAFT' OR (parent_status='REQUESTED' AND approval_status='RETURNED')) THEN
        RAISE EXCEPTION 'submitted stock transfer content is immutable' USING ERRCODE='23514';
      END IF;
    END IF;
    IF NEW.shipped_qty_base<OLD.shipped_qty_base OR NEW.received_qty_base<OLD.received_qty_base OR NEW.accounted_qty_base<OLD.accounted_qty_base THEN
      RAISE EXCEPTION 'stock transfer cumulative quantities cannot decrease' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN COALESCE(NEW,OLD);
END $$;
CREATE TRIGGER stock_transfer_items_mutation_guard BEFORE INSERT OR UPDATE OR DELETE ON stock_transfer_items
FOR EACH ROW EXECUTE FUNCTION enforce_stock_transfer_item_mutation();

CREATE OR REPLACE FUNCTION enforce_stock_transfer_item_ownership() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE source_warehouse uuid; destination_warehouse uuid;
BEGIN
  SELECT transfer.source_warehouse_id,transfer.destination_warehouse_id
    INTO source_warehouse,destination_warehouse
  FROM stock_transfers transfer
  WHERE transfer.company_id=NEW.company_id AND transfer.id=NEW.stock_transfer_id;
  IF NOT EXISTS (
    SELECT 1 FROM product_skus sku
    JOIN sku_units unit ON unit.company_id=sku.company_id AND unit.sku_id=sku.id
    JOIN stock_locations source ON source.company_id=sku.company_id AND source.id=NEW.source_stock_location_id
    JOIN stock_locations destination ON destination.company_id=sku.company_id AND destination.id=NEW.destination_stock_location_id
    WHERE sku.company_id=NEW.company_id AND sku.id=NEW.sku_id AND NEW.sku_unit_id=unit.id
      AND sku.active=true AND sku.deleted_at IS NULL AND unit.active=true AND unit.deleted_at IS NULL
      AND source.location_type='WAREHOUSE' AND source.warehouse_id=source_warehouse
      AND destination.location_type='WAREHOUSE' AND destination.warehouse_id=destination_warehouse
      AND source.active=true AND source.deleted_at IS NULL
      AND destination.active=true AND destination.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'transfer item references must belong to the transfer company and warehouses'
      USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_transfer_items_ownership_guard
BEFORE INSERT OR UPDATE OF company_id,stock_transfer_id,sku_id,sku_unit_id,source_stock_location_id,destination_stock_location_id
ON stock_transfer_items FOR EACH ROW EXECUTE FUNCTION enforce_stock_transfer_item_ownership();

CREATE OR REPLACE FUNCTION enforce_stock_reservation_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.stock_transfer_id IS DISTINCT FROM OLD.stock_transfer_id
    OR NEW.stock_transfer_item_id IS DISTINCT FROM OLD.stock_transfer_item_id
    OR NEW.sku_id IS DISTINCT FROM OLD.sku_id OR NEW.stock_location_id IS DISTINCT FROM OLD.stock_location_id
    OR NEW.quantity_reserved_base IS DISTINCT FROM OLD.quantity_reserved_base
    OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by
  THEN RAISE EXCEPTION 'stock reservation identity and approved quantity are immutable' USING ERRCODE='23514'; END IF;
  IF NEW.version_no<>OLD.version_no+1 OR NEW.quantity_consumed_base<OLD.quantity_consumed_base THEN
    RAISE EXCEPTION 'stock reservation version or consumption is invalid' USING ERRCODE='23514';
  END IF;
  IF OLD.status IN('CONSUMED','RELEASED','CANCELLED') THEN
    RAISE EXCEPTION 'terminal stock reservation is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_reservations_update_guard BEFORE UPDATE ON stock_reservations
FOR EACH ROW EXECUTE FUNCTION enforce_stock_reservation_update();

CREATE OR REPLACE FUNCTION enforce_stock_transfer_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE linked_approval_status varchar(24);
BEGIN
  IF NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.document_no IS DISTINCT FROM OLD.document_no OR NEW.source_branch_id IS DISTINCT FROM OLD.source_branch_id
    OR NEW.source_warehouse_id IS DISTINCT FROM OLD.source_warehouse_id
    OR NEW.destination_branch_id IS DISTINCT FROM OLD.destination_branch_id
    OR NEW.destination_warehouse_id IS DISTINCT FROM OLD.destination_warehouse_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by
  THEN RAISE EXCEPTION 'stock transfer identity is immutable' USING ERRCODE='23514'; END IF;
  IF NEW.version_no<>OLD.version_no+1 THEN RAISE EXCEPTION 'stock transfer version_no must increment by one' USING ERRCODE='23514'; END IF;
  IF OLD.approval_request_id IS NOT NULL THEN
    SELECT status INTO linked_approval_status FROM approval_requests
    WHERE company_id=OLD.company_id AND id=OLD.approval_request_id;
  END IF;
  IF OLD.status<>'DRAFT' AND (
    NEW.reason_code_id IS DISTINCT FROM OLD.reason_code_id OR NEW.notes IS DISTINCT FROM OLD.notes
  ) AND NOT (OLD.status='REQUESTED' AND linked_approval_status='RETURNED') THEN
    RAISE EXCEPTION 'requested stock transfer content is immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.status='DRAFT' AND NEW.status NOT IN('DRAFT','REQUESTED','CANCELLED') THEN RAISE EXCEPTION 'invalid transfer transition from DRAFT' USING ERRCODE='23514';
  ELSIF OLD.status='REQUESTED' AND NEW.status NOT IN('REQUESTED','APPROVED','CANCELLED') THEN RAISE EXCEPTION 'invalid transfer transition from REQUESTED' USING ERRCODE='23514';
  ELSIF OLD.status='APPROVED' AND NEW.status NOT IN('APPROVED','PICKING','SHIPPED','IN_TRANSIT','CANCELLED') THEN RAISE EXCEPTION 'invalid transfer transition from APPROVED' USING ERRCODE='23514';
  ELSIF OLD.status='PICKING' AND NEW.status NOT IN('PICKING','SHIPPED','IN_TRANSIT','CANCELLED') THEN RAISE EXCEPTION 'invalid transfer transition from PICKING' USING ERRCODE='23514';
  ELSIF OLD.status='SHIPPED' AND NEW.status NOT IN('SHIPPED','IN_TRANSIT') THEN RAISE EXCEPTION 'invalid transfer transition from SHIPPED' USING ERRCODE='23514';
  ELSIF OLD.status='IN_TRANSIT' AND NEW.status NOT IN('IN_TRANSIT','PARTIAL_RECEIVED','RECEIVED') THEN RAISE EXCEPTION 'invalid transfer transition from IN_TRANSIT' USING ERRCODE='23514';
  ELSIF OLD.status='PARTIAL_RECEIVED' AND NEW.status NOT IN('PARTIAL_RECEIVED','RECEIVED') THEN RAISE EXCEPTION 'invalid transfer transition from PARTIAL_RECEIVED' USING ERRCODE='23514';
  ELSIF OLD.status='RECEIVED' AND NEW.status NOT IN('RECEIVED','COMPLETED') THEN RAISE EXCEPTION 'invalid transfer transition from RECEIVED' USING ERRCODE='23514';
  ELSIF OLD.status IN('COMPLETED','CANCELLED') THEN RAISE EXCEPTION 'terminal stock transfer is immutable' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_transfers_update_guard BEFORE UPDATE ON stock_transfers FOR EACH ROW EXECUTE FUNCTION enforce_stock_transfer_update();

CREATE OR REPLACE FUNCTION block_transfer_evidence_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'transfer evidence is append-only' USING ERRCODE='23514'; END $$;
CREATE TRIGGER stock_reservations_no_delete BEFORE DELETE ON stock_reservations FOR EACH ROW EXECUTE FUNCTION block_transfer_evidence_mutation();
CREATE TRIGGER transfer_dispatches_no_update_delete BEFORE UPDATE OR DELETE ON transfer_dispatches FOR EACH ROW EXECUTE FUNCTION block_transfer_evidence_mutation();
CREATE TRIGGER transfer_dispatch_items_no_update_delete BEFORE UPDATE OR DELETE ON transfer_dispatch_items FOR EACH ROW EXECUTE FUNCTION block_transfer_evidence_mutation();
CREATE TRIGGER transfer_receipts_no_update_delete BEFORE UPDATE OR DELETE ON transfer_receipts FOR EACH ROW EXECUTE FUNCTION block_transfer_evidence_mutation();
CREATE TRIGGER transfer_receipt_items_no_update_delete BEFORE UPDATE OR DELETE ON transfer_receipt_items FOR EACH ROW EXECUTE FUNCTION block_transfer_evidence_mutation();
CREATE TRIGGER transfer_discrepancy_resolutions_no_update_delete BEFORE UPDATE OR DELETE ON transfer_discrepancy_resolutions FOR EACH ROW EXECUTE FUNCTION block_transfer_evidence_mutation();
CREATE TRIGGER stock_transfers_no_delete BEFORE DELETE ON stock_transfers FOR EACH ROW EXECUTE FUNCTION block_transfer_evidence_mutation();

COMMENT ON TABLE stock_transfers IS 'Canonical same-company warehouse transfer; approval state is independently derived from F0-B.';
COMMENT ON TABLE transfer_dispatches IS 'Immutable dispatch event backed by a zero-sum source-to-IN_TRANSIT posting.';
COMMENT ON TABLE transfer_receipts IS 'Immutable receipt event backed by a zero-sum IN_TRANSIT-to-custody posting.';
COMMENT ON TABLE transfer_discrepancies IS 'Immutable discrepancy identity; approved resolution appends separate resolution evidence.';
