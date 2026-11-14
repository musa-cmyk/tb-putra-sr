-- DLV-01/03 additive schema only; no seed, grant, command, posting or policy activation.
-- Lock Database: TXN_BRANCH + delivery_orders, LINE + delivery_order_items,
-- EVENT + delivery_assignments/attempts, ROOT + proof_of_delivery.
-- Applied only by the existing transactional/checksummed migration runner, when authorized.
-- No IF NOT EXISTS: an untracked/conflicting relation must fail rather than mask drift.
-- Cross-row undelivered-quantity/fulfillment checks, stock/reservation/COD effects and
-- policy-dependent POD validation remain duties of future authorized command transactions.
-- This migration does not introduce a Delivery writer or weaken the Sales guards.

CREATE TABLE delivery_orders (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  document_no varchar(64) NOT NULL,
  status varchar(32) NOT NULL,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  posted_at timestamptz,
  posted_by uuid,
  cancelled_at timestamptz,
  cancelled_by uuid,
  cancel_reason_code_id uuid,
  sales_order_id uuid NOT NULL,
  customer_id uuid,
  delivery_address_id uuid NOT NULL,
  scheduled_date date,
  delivery_fee numeric(19,2) NOT NULL DEFAULT 0,
  cod_amount numeric(19,2) NOT NULL DEFAULT 0,
  source_warehouse_id uuid NOT NULL,
  notes text,
  CONSTRAINT delivery_orders_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT delivery_orders_document_uq UNIQUE (company_id, branch_id, document_no),
  CONSTRAINT delivery_orders_status_ck CHECK (status IN (
    'WAITING', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY', 'PARTIAL_DELIVERED',
    'DELIVERED', 'FAILED', 'RETURNING', 'RETURNED', 'CLOSED', 'CANCELLED'
  )),
  CONSTRAINT delivery_orders_branch_fk FOREIGN KEY (company_id, branch_id)
    REFERENCES branches(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT delivery_orders_warehouse_fk FOREIGN KEY (company_id, branch_id, source_warehouse_id)
    REFERENCES warehouses(company_id, branch_id, id) ON DELETE RESTRICT,
  CONSTRAINT delivery_orders_sale_fk FOREIGN KEY (company_id, sales_order_id)
    REFERENCES sales_orders(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT delivery_orders_customer_fk FOREIGN KEY (company_id, customer_id)
    REFERENCES customers(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT delivery_orders_address_fk FOREIGN KEY (company_id, delivery_address_id)
    REFERENCES customer_addresses(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT delivery_orders_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT delivery_orders_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT delivery_orders_posted_by_fk FOREIGN KEY (company_id, posted_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT delivery_orders_cancelled_by_fk FOREIGN KEY (company_id, cancelled_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT delivery_orders_cancel_reason_fk FOREIGN KEY (company_id, cancel_reason_code_id)
    REFERENCES reason_codes(company_id, id) ON DELETE RESTRICT
);

CREATE INDEX delivery_orders_cursor_idx ON delivery_orders (company_id, document_no, id);
CREATE INDEX delivery_orders_schedule_status_idx ON delivery_orders (scheduled_date, status);
CREATE INDEX delivery_orders_customer_idx ON delivery_orders (customer_id);
-- Not unique: one sale may be split into multiple deliveries.
CREATE INDEX delivery_orders_sale_idx ON delivery_orders (sales_order_id);
CREATE INDEX delivery_orders_warehouse_cursor_idx
  ON delivery_orders (company_id, source_warehouse_id, document_no, id);

CREATE TABLE delivery_order_items (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  line_no integer NOT NULL CHECK (line_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  delivery_order_id uuid NOT NULL,
  sales_order_item_id uuid NOT NULL,
  sku_id uuid NOT NULL,
  planned_qty_base numeric(19,4) NOT NULL,
  dispatched_qty_base numeric(19,4) NOT NULL DEFAULT 0,
  delivered_qty_base numeric(19,4) NOT NULL DEFAULT 0,
  returned_qty_base numeric(19,4) NOT NULL DEFAULT 0,
  CONSTRAINT delivery_order_items_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT delivery_order_items_line_uq UNIQUE (delivery_order_id, line_no),
  CONSTRAINT delivery_order_items_quantities_ck CHECK (
    planned_qty_base >= 0 AND dispatched_qty_base >= 0
    AND delivered_qty_base >= 0 AND returned_qty_base >= 0
  ),
  CONSTRAINT delivery_order_items_parent_fk FOREIGN KEY (company_id, delivery_order_id)
    REFERENCES delivery_orders(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT delivery_order_items_sale_item_fk FOREIGN KEY (company_id, sales_order_item_id)
    REFERENCES sales_order_items(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT delivery_order_items_sku_fk FOREIGN KEY (company_id, sku_id)
    REFERENCES product_skus(company_id, id) ON DELETE RESTRICT
);
-- The unique line index already has delivery_order_id as its leading key.
CREATE INDEX delivery_order_items_sale_item_idx ON delivery_order_items (sales_order_item_id);

CREATE TABLE delivery_assignments (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  delivery_order_id uuid NOT NULL,
  driver_employee_id uuid NOT NULL,
  warehouse_employee_id uuid,
  vehicle_reference varchar(96),
  assigned_by uuid NOT NULL,
  unassigned_at timestamptz,
  CONSTRAINT delivery_assignments_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT delivery_assignments_parent_fk FOREIGN KEY (company_id, delivery_order_id)
    REFERENCES delivery_orders(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT delivery_assignments_driver_fk FOREIGN KEY (company_id, driver_employee_id)
    REFERENCES employees(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT delivery_assignments_warehouse_employee_fk FOREIGN KEY (company_id, warehouse_employee_id)
    REFERENCES employees(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT delivery_assignments_assigned_by_fk FOREIGN KEY (company_id, assigned_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX delivery_assignments_one_active_uq
  ON delivery_assignments (delivery_order_id) WHERE unassigned_at IS NULL;
CREATE INDEX delivery_assignments_driver_time_idx ON delivery_assignments (driver_employee_id, occurred_at);
CREATE INDEX delivery_assignments_history_idx
  ON delivery_assignments (company_id, delivery_order_id, occurred_at, id);

CREATE TABLE delivery_attempts (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  delivery_order_id uuid NOT NULL,
  attempt_no integer NOT NULL CHECK (attempt_no > 0),
  dispatch_at timestamptz,
  arrived_at timestamptz,
  completed_at timestamptz,
  outcome varchar(24) NOT NULL,
  failure_reason_code_id uuid,
  return_received_at timestamptz,
  CONSTRAINT delivery_attempts_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT delivery_attempts_number_uq UNIQUE (delivery_order_id, attempt_no),
  CONSTRAINT delivery_attempts_parent_fk FOREIGN KEY (company_id, delivery_order_id)
    REFERENCES delivery_orders(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT delivery_attempts_failure_reason_fk FOREIGN KEY (company_id, failure_reason_code_id)
    REFERENCES reason_codes(company_id, id) ON DELETE RESTRICT
);
-- The unique attempt index covers delivery_order_id/attempt_no history ordering.
CREATE INDEX delivery_attempts_outcome_idx ON delivery_attempts (outcome);

CREATE TABLE proof_of_delivery (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  delivery_attempt_id uuid NOT NULL,
  recipient_name varchar(160) NOT NULL,
  received_at timestamptz NOT NULL,
  signature_attachment_id uuid,
  photo_attachment_id uuid,
  latitude numeric(10,7),
  longitude numeric(10,7),
  notes text,
  CONSTRAINT proof_of_delivery_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT proof_of_delivery_attempt_uq UNIQUE (delivery_attempt_id),
  CONSTRAINT proof_of_delivery_attempt_fk FOREIGN KEY (company_id, delivery_attempt_id)
    REFERENCES delivery_attempts(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT proof_of_delivery_signature_fk FOREIGN KEY (company_id, signature_attachment_id)
    REFERENCES attachments(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT proof_of_delivery_photo_fk FOREIGN KEY (company_id, photo_attachment_id)
    REFERENCES attachments(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT proof_of_delivery_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT proof_of_delivery_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT
);
-- The unique attempt constraint already supplies the required attempt lookup index.
CREATE INDEX proof_of_delivery_received_idx ON proof_of_delivery (received_at);
