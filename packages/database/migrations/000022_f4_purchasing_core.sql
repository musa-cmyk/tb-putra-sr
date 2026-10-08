-- F4-DEC-001..015 / 011A. Additive structure only: no business role, policy,
-- tax, tolerance, costing, allowance, sequence format or production fixture seed.
CREATE TABLE suppliers (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  supplier_no varchar(48) NOT NULL, name varchar(200) NOT NULL,
  phone varchar(32), email varchar(160), tax_number varchar(64),
  tax_number_ciphertext bytea, tax_number_key_id varchar(96),
  address_json jsonb NOT NULL, default_payment_term_days integer NOT NULL CHECK (default_payment_term_days >= 0),
  active boolean NOT NULL DEFAULT true, version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid, deleted_at timestamptz,
  UNIQUE(company_id,id), UNIQUE(company_id,supplier_no),
  CHECK (length(btrim(name)) > 0), CHECK (tax_number IS NULL),
  CHECK ((tax_number_ciphertext IS NULL) = (tax_number_key_id IS NULL)),
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX suppliers_name_idx ON suppliers(company_id,name,id);
CREATE TABLE supplier_contacts (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  supplier_id uuid NOT NULL, name varchar(160) NOT NULL, role_title varchar(96),
  phone varchar(32), email varchar(160), is_primary boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true, version_no integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid, deleted_at timestamptz,
  UNIQUE(company_id,id), FOREIGN KEY(company_id,supplier_id) REFERENCES suppliers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX supplier_contacts_primary_uq ON supplier_contacts(company_id,supplier_id)
  WHERE is_primary AND active AND deleted_at IS NULL;

CREATE TABLE document_sequences (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid, document_type varchar(48) NOT NULL, prefix_template varchar(64) NOT NULL,
  period_pattern varchar(24) NOT NULL CHECK (period_pattern IN ('NONE','YYYY','YYYYMM')),
  reset_policy varchar(16) NOT NULL CHECK (reset_policy IN ('NONE','YEARLY','MONTHLY')),
  last_value bigint NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  effective_from timestamptz NOT NULL, effective_to timestamptz,
  active boolean NOT NULL DEFAULT true, version_no integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid, deleted_at timestamptz,
  UNIQUE(company_id,id),
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  CHECK (effective_to IS NULL OR effective_to>effective_from),
  CHECK ((period_pattern='NONE' AND reset_policy='NONE') OR
    (period_pattern='YYYY' AND reset_policy='YEARLY') OR (period_pattern='YYYYMM' AND reset_policy='MONTHLY'))
);
CREATE UNIQUE INDEX document_sequences_scope_uq ON document_sequences
  (company_id,COALESCE(branch_id,'00000000-0000-0000-0000-000000000000'::uuid),document_type)
  WHERE active AND deleted_at IS NULL;
CREATE TABLE document_sequence_periods (
  company_id uuid NOT NULL, sequence_id uuid NOT NULL, period_key varchar(24) NOT NULL,
  last_value bigint NOT NULL CHECK(last_value > 0), PRIMARY KEY(company_id,sequence_id,period_key),
  FOREIGN KEY(company_id,sequence_id) REFERENCES document_sequences(company_id,id) ON DELETE RESTRICT
);
CREATE TABLE document_number_allocations (
  id uuid PRIMARY KEY, company_id uuid NOT NULL, sequence_id uuid NOT NULL,
  document_type varchar(48) NOT NULL, document_id uuid NOT NULL, document_no varchar(96) NOT NULL,
  period_key varchar(24) NOT NULL, allocated_value bigint NOT NULL CHECK(allocated_value > 0),
  occurred_at timestamptz NOT NULL DEFAULT now(), actor_id uuid NOT NULL,
  UNIQUE(company_id,document_type,document_id), UNIQUE(company_id,document_type,document_no),
  UNIQUE(sequence_id,period_key,allocated_value),
  FOREIGN KEY(company_id,sequence_id) REFERENCES document_sequences(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,actor_id) REFERENCES users(company_id,id) ON DELETE RESTRICT
);

CREATE TABLE purchasing_configurations (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid, config_key varchar(48) NOT NULL, value_json jsonb NOT NULL,
  effective_from timestamptz NOT NULL, effective_to timestamptz,
  active boolean NOT NULL DEFAULT true, version_no integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  CHECK(effective_to IS NULL OR effective_to > effective_from),
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX purchasing_config_effective_idx ON purchasing_configurations(company_id,config_key,branch_id,effective_from);

CREATE TABLE purchase_orders (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL, warehouse_id uuid NOT NULL, supplier_id uuid NOT NULL,
  document_no varchar(96) NOT NULL, status varchar(32) NOT NULL DEFAULT 'DRAFT'
    CHECK(status IN ('DRAFT','REQUESTED','RETURNED','APPROVED','PARTIAL_RECEIVED','RECEIVED','CLOSED','CANCELLED')),
  order_date date NOT NULL, expected_date date, currency_code char(3) NOT NULL,
  payment_term_days integer NOT NULL CHECK(payment_term_days >= 0),
  subtotal numeric(19,2) NOT NULL CHECK(subtotal >= 0), discount_total numeric(19,2) NOT NULL CHECK(discount_total >= 0),
  tax_total numeric(19,2) NOT NULL CHECK(tax_total >= 0), grand_total numeric(19,2) NOT NULL CHECK(grand_total >= 0),
  supplier_snapshot_json jsonb NOT NULL, approval_request_id uuid, notes text,
  close_reason text, cancel_reason text,
  version_no integer NOT NULL DEFAULT 1 CHECK(version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  UNIQUE(company_id,id), UNIQUE(company_id,document_no),
  CHECK(grand_total = subtotal - discount_total + tax_total),
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,warehouse_id) REFERENCES warehouses(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,supplier_id) REFERENCES suppliers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX purchase_orders_queue_idx ON purchase_orders(company_id,warehouse_id,status,created_at,id);
CREATE INDEX purchase_orders_supplier_idx ON purchase_orders(company_id,supplier_id,order_date);
CREATE TABLE purchase_order_items (
  id uuid PRIMARY KEY, company_id uuid NOT NULL, purchase_order_id uuid NOT NULL,
  line_no integer NOT NULL CHECK(line_no > 0), sku_id uuid NOT NULL, unit_id uuid NOT NULL, sku_unit_id uuid NOT NULL,
  description_snapshot varchar(240) NOT NULL,
  qty numeric(19,4) NOT NULL CHECK(qty > 0), conversion_to_base numeric(19,8) NOT NULL CHECK(conversion_to_base > 0),
  qty_base numeric(19,4) NOT NULL CHECK(qty_base > 0), unit_price numeric(19,2) NOT NULL CHECK(unit_price >= 0),
  discount_amount numeric(19,2) NOT NULL CHECK(discount_amount >= 0), tax_amount numeric(19,2) NOT NULL CHECK(tax_amount >= 0),
  line_total numeric(19,2) NOT NULL CHECK(line_total >= 0),
  received_qty_base_cache numeric(19,4) NOT NULL DEFAULT 0 CHECK(received_qty_base_cache >= 0),
  CHECK(qty_base = qty * conversion_to_base),
  CHECK(line_total = qty * unit_price - discount_amount + tax_amount),
  UNIQUE(company_id,id), UNIQUE(purchase_order_id,line_no),
  FOREIGN KEY(company_id,purchase_order_id) REFERENCES purchase_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sku_id) REFERENCES product_skus(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,unit_id) REFERENCES units(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sku_unit_id) REFERENCES sku_units(company_id,id) ON DELETE RESTRICT
);
CREATE TABLE purchase_order_communications (
  id uuid PRIMARY KEY, company_id uuid NOT NULL, branch_id uuid NOT NULL, purchase_order_id uuid NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(), sent_by uuid NOT NULL, reference varchar(240), note text,
  correlation_id varchar(96) NOT NULL,
  UNIQUE(company_id,id),
  FOREIGN KEY(company_id,purchase_order_id) REFERENCES purchase_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sent_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);

CREATE TABLE goods_receipts (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL, warehouse_id uuid NOT NULL, supplier_id uuid NOT NULL, purchase_order_id uuid,
  document_no varchar(96) NOT NULL, receipt_type varchar(16) NOT NULL CHECK(receipt_type IN ('PO','NON_PO')),
  status varchar(32) NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','PENDING_APPROVAL','POSTED','CANCELLED')),
  received_at timestamptz NOT NULL, received_by uuid NOT NULL, supplier_document_no varchar(96) NOT NULL,
  reason_code_id uuid, reference varchar(240), notes text, approval_request_id uuid,
  inventory_posting_id uuid, posted_at timestamptz, posted_by uuid,
  version_no integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  UNIQUE(company_id,id), UNIQUE(company_id,document_no),
  UNIQUE(company_id,supplier_id,supplier_document_no),
  CHECK((receipt_type='PO' AND purchase_order_id IS NOT NULL) OR
    (receipt_type='NON_PO' AND purchase_order_id IS NULL AND reason_code_id IS NOT NULL AND reference IS NOT NULL)),
  CHECK((status='POSTED') = (posted_at IS NOT NULL AND posted_by IS NOT NULL)),
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,warehouse_id) REFERENCES warehouses(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,supplier_id) REFERENCES suppliers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,purchase_order_id) REFERENCES purchase_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,reason_code_id) REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,inventory_posting_id) REFERENCES inventory_postings(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,received_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,posted_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX goods_receipts_queue_idx ON goods_receipts(company_id,warehouse_id,status,created_at,id);
CREATE INDEX goods_receipts_po_idx ON goods_receipts(company_id,purchase_order_id,status);
CREATE TABLE goods_receipt_items (
  id uuid PRIMARY KEY, company_id uuid NOT NULL, goods_receipt_id uuid NOT NULL, line_no integer NOT NULL,
  purchase_order_item_id uuid, sku_id uuid NOT NULL, unit_id uuid NOT NULL, sku_unit_id uuid NOT NULL,
  conversion_to_base numeric(19,8) NOT NULL CHECK(conversion_to_base > 0),
  received_qty numeric(19,4) NOT NULL CHECK(received_qty > 0), received_qty_base numeric(19,4) NOT NULL CHECK(received_qty_base > 0),
  accepted_qty_base numeric(19,4) NOT NULL CHECK(accepted_qty_base >= 0), rejected_qty_base numeric(19,4) NOT NULL CHECK(rejected_qty_base >= 0),
  stock_location_id uuid NOT NULL, condition varchar(16) NOT NULL CHECK(condition IN ('GOOD','DAMAGED')),
  unit_cost numeric(19,6) NOT NULL CHECK(unit_cost >= 0), batch_no varchar(64), expiry_date date,
  reason_code_id uuid, evidence_reference varchar(240),
  UNIQUE(company_id,id), UNIQUE(goods_receipt_id,line_no),
  CHECK(accepted_qty_base + rejected_qty_base = received_qty_base),
  CHECK(received_qty_base = received_qty * conversion_to_base),
  CHECK((rejected_qty_base = 0 AND condition='GOOD') OR reason_code_id IS NOT NULL),
  FOREIGN KEY(company_id,goods_receipt_id) REFERENCES goods_receipts(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,purchase_order_item_id) REFERENCES purchase_order_items(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sku_id) REFERENCES product_skus(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,unit_id) REFERENCES units(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sku_unit_id) REFERENCES sku_units(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,stock_location_id) REFERENCES stock_locations(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,reason_code_id) REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX goods_receipt_items_po_idx ON goods_receipt_items(company_id,purchase_order_item_id);
CREATE TABLE goods_receipt_discrepancies (
  id uuid PRIMARY KEY, company_id uuid NOT NULL, goods_receipt_id uuid NOT NULL, goods_receipt_item_id uuid NOT NULL,
  category varchar(24) NOT NULL CHECK(category IN ('SHORT_RECEIPT','OVER_RECEIPT','DAMAGED','REJECTED','WRONG_ITEM')),
  quantity_base numeric(19,4) NOT NULL CHECK(quantity_base > 0), reason_code_id uuid NOT NULL,
  evidence_reference varchar(240), created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  UNIQUE(company_id,goods_receipt_item_id,category),
  FOREIGN KEY(company_id,goods_receipt_id) REFERENCES goods_receipts(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,goods_receipt_item_id) REFERENCES goods_receipt_items(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,reason_code_id) REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE TABLE goods_receipt_reversals (
  id uuid PRIMARY KEY, company_id uuid NOT NULL, goods_receipt_id uuid NOT NULL,
  document_no varchar(96) NOT NULL, status varchar(16) NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','REQUESTED','POSTED')),
  reason_code_id uuid NOT NULL, reason text NOT NULL CHECK(length(btrim(reason)) > 0),
  approval_request_id uuid, inventory_posting_id uuid, posted_at timestamptz, posted_by uuid,
  version_no integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  UNIQUE(company_id,id), UNIQUE(company_id,document_no),
  FOREIGN KEY(company_id,goods_receipt_id) REFERENCES goods_receipts(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,reason_code_id) REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,inventory_posting_id) REFERENCES inventory_postings(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,posted_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  CHECK((status='POSTED') = (posted_at IS NOT NULL AND posted_by IS NOT NULL))
);
CREATE INDEX goods_receipt_reversals_origin_idx ON goods_receipt_reversals(company_id,goods_receipt_id,status);
CREATE TABLE goods_receipt_reversal_items (
  id uuid PRIMARY KEY, company_id uuid NOT NULL, reversal_id uuid NOT NULL, goods_receipt_item_id uuid NOT NULL,
  quantity_base numeric(19,4) NOT NULL CHECK(quantity_base > 0),
  UNIQUE(company_id,id), UNIQUE(reversal_id,goods_receipt_item_id),
  FOREIGN KEY(company_id,reversal_id) REFERENCES goods_receipt_reversals(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,goods_receipt_item_id) REFERENCES goods_receipt_items(company_id,id) ON DELETE RESTRICT
);
-- Canonical downstream physical-return boundary, not a fake Finance ledger.
CREATE TABLE purchase_return_physical_evidence (
  id uuid PRIMARY KEY, company_id uuid NOT NULL, goods_receipt_item_id uuid NOT NULL,
  source_document_id uuid NOT NULL, inventory_posting_id uuid NOT NULL,
  quantity_base numeric(19,4) NOT NULL CHECK(quantity_base > 0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  UNIQUE(company_id,source_document_id,goods_receipt_item_id),
  FOREIGN KEY(company_id,goods_receipt_item_id) REFERENCES goods_receipt_items(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,inventory_posting_id) REFERENCES inventory_postings(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);

CREATE TABLE supplier_invoices (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL, supplier_id uuid NOT NULL, purchase_order_id uuid,
  supplier_invoice_no varchar(96) NOT NULL, invoice_date date NOT NULL, due_date date NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'DRAFT' CHECK(status='DRAFT'),
  match_status varchar(16) NOT NULL CHECK(match_status IN ('MATCHED','MISMATCH')),
  original_amount numeric(19,2) NOT NULL CHECK(original_amount >= 0),
  match_facts_json jsonb NOT NULL, version_no integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  UNIQUE(company_id,id), UNIQUE(company_id,supplier_id,supplier_invoice_no),
  FOREIGN KEY(company_id,supplier_id) REFERENCES suppliers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,purchase_order_id) REFERENCES purchase_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE TABLE supplier_invoice_items (
  id uuid PRIMARY KEY, company_id uuid NOT NULL, supplier_invoice_id uuid NOT NULL, line_no integer NOT NULL,
  goods_receipt_item_id uuid NOT NULL, sku_id uuid NOT NULL, description varchar(240) NOT NULL,
  qty_base numeric(19,4) NOT NULL CHECK(qty_base > 0), unit_price numeric(19,2) NOT NULL CHECK(unit_price >= 0),
  tax_amount numeric(19,2) NOT NULL CHECK(tax_amount >= 0), line_total numeric(19,2) NOT NULL CHECK(line_total >= 0),
  match_variance_amount numeric(19,2) NOT NULL,
  UNIQUE(supplier_invoice_id,line_no),
  FOREIGN KEY(company_id,supplier_invoice_id) REFERENCES supplier_invoices(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,goods_receipt_item_id) REFERENCES goods_receipt_items(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sku_id) REFERENCES product_skus(company_id,id) ON DELETE RESTRICT
);

CREATE FUNCTION f4_block_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'F4 evidence is append-only' USING ERRCODE='23514'; END; $$;
DO $$ DECLARE name text; BEGIN
  FOREACH name IN ARRAY ARRAY['document_number_allocations','purchase_order_communications',
    'goods_receipt_discrepancies','purchase_return_physical_evidence','supplier_invoice_items'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION f4_block_append_only()',name || '_immutable',name);
  END LOOP;
END; $$;
CREATE FUNCTION f4_guard_po() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'PO history cannot be deleted' USING ERRCODE='23514'; END IF;
  IF OLD.status NOT IN ('DRAFT','RETURNED') AND
    (to_jsonb(NEW) - ARRAY['status','approval_request_id','version_no','updated_at','updated_by','close_reason','cancel_reason'])
      IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','approval_request_id','version_no','updated_at','updated_by','close_reason','cancel_reason']) THEN
    RAISE EXCEPTION 'PO commercial snapshot is immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.status IN ('CLOSED','CANCELLED') AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'PO terminal state is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER purchase_orders_guard BEFORE UPDATE OR DELETE ON purchase_orders FOR EACH ROW EXECUTE FUNCTION f4_guard_po();
CREATE FUNCTION f4_guard_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_status text; parent_id uuid; tenant uuid;
BEGIN
  IF TG_OP='DELETE' THEN parent_id:=OLD.purchase_order_id; tenant:=OLD.company_id;
  ELSE parent_id:=NEW.purchase_order_id; tenant:=NEW.company_id; END IF;
  SELECT status INTO parent_status FROM purchase_orders WHERE company_id=tenant AND id=parent_id FOR UPDATE;
  IF parent_status NOT IN ('DRAFT','RETURNED') AND
    (TG_OP <> 'UPDATE' OR (to_jsonb(NEW)-'received_qty_base_cache') IS DISTINCT FROM (to_jsonb(OLD)-'received_qty_base_cache')) THEN
    RAISE EXCEPTION 'PO lines are immutable outside revision' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END; $$;
CREATE TRIGGER purchase_order_items_guard BEFORE INSERT OR UPDATE OR DELETE ON purchase_order_items FOR EACH ROW EXECUTE FUNCTION f4_guard_line();
CREATE FUNCTION f4_guard_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' OR OLD.status='POSTED' THEN
    RAISE EXCEPTION 'Posted receipt/counter history is immutable' USING ERRCODE='23514';
  END IF; RETURN NEW;
END; $$;
CREATE TRIGGER goods_receipts_guard BEFORE UPDATE OR DELETE ON goods_receipts FOR EACH ROW EXECUTE FUNCTION f4_guard_receipt();
CREATE TRIGGER goods_receipt_reversals_guard BEFORE UPDATE OR DELETE ON goods_receipt_reversals FOR EACH ROW EXECUTE FUNCTION f4_guard_receipt();
CREATE FUNCTION f4_guard_receipt_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_status text;
BEGIN
  IF TG_TABLE_NAME='goods_receipt_items' THEN
    SELECT status INTO parent_status FROM goods_receipts WHERE company_id=COALESCE(NEW.company_id,OLD.company_id)
      AND id=COALESCE(NEW.goods_receipt_id,OLD.goods_receipt_id) FOR UPDATE;
  ELSE
    SELECT status INTO parent_status FROM goods_receipt_reversals WHERE company_id=COALESCE(NEW.company_id,OLD.company_id)
      AND id=COALESCE(NEW.reversal_id,OLD.reversal_id) FOR UPDATE;
  END IF;
  IF parent_status <> 'DRAFT' THEN RAISE EXCEPTION 'Receipt proposal lines are immutable' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END; $$;
CREATE TRIGGER goods_receipt_items_guard BEFORE INSERT OR UPDATE OR DELETE ON goods_receipt_items FOR EACH ROW EXECUTE FUNCTION f4_guard_receipt_line();
CREATE TRIGGER goods_receipt_reversal_items_guard BEFORE INSERT OR UPDATE OR DELETE ON goods_receipt_reversal_items FOR EACH ROW EXECUTE FUNCTION f4_guard_receipt_line();

CREATE FUNCTION f4_check_reversal_total() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE original uuid; tenant uuid; line record; disposed numeric; reversed numeric;
BEGIN
  tenant:=NEW.company_id;
  IF TG_TABLE_NAME='goods_receipt_reversals' THEN
    IF NEW.status<>'POSTED' THEN RETURN NULL; END IF;
    original:=NEW.goods_receipt_id;
  ELSE SELECT goods_receipt_id INTO original FROM goods_receipt_items WHERE company_id=tenant AND id=NEW.goods_receipt_item_id;
  END IF;
  PERFORM id FROM goods_receipts WHERE company_id=tenant AND id=original FOR UPDATE;
  FOR line IN SELECT id,accepted_qty_base FROM goods_receipt_items WHERE company_id=tenant AND goods_receipt_id=original ORDER BY id LOOP
    SELECT coalesce(sum(i.quantity_base),0) INTO reversed FROM goods_receipt_reversal_items i JOIN goods_receipt_reversals r ON r.company_id=i.company_id AND r.id=i.reversal_id WHERE i.company_id=tenant AND i.goods_receipt_item_id=line.id AND r.status='POSTED';
    SELECT coalesce(sum(quantity_base),0) INTO disposed FROM purchase_return_physical_evidence WHERE company_id=tenant AND goods_receipt_item_id=line.id;
    IF reversed+disposed>line.accepted_qty_base THEN RAISE EXCEPTION 'Cumulative receipt correction exceeds accepted quantity' USING ERRCODE='23514'; END IF;
  END LOOP;
  RETURN NULL;
END; $$;
CREATE CONSTRAINT TRIGGER goods_receipt_reversals_quantity AFTER INSERT OR UPDATE ON goods_receipt_reversals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION f4_check_reversal_total();
CREATE CONSTRAINT TRIGGER purchase_return_physical_quantity AFTER INSERT ON purchase_return_physical_evidence DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION f4_check_reversal_total();

CREATE FUNCTION f4_check_lineage() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent record; source record; location record;
BEGIN
  IF TG_TABLE_NAME='goods_receipt_reversal_items' THEN
    SELECT * INTO parent FROM goods_receipt_reversals WHERE company_id=NEW.company_id AND id=NEW.reversal_id;
    SELECT * INTO source FROM goods_receipt_items WHERE company_id=NEW.company_id AND id=NEW.goods_receipt_item_id;
    IF parent.goods_receipt_id IS DISTINCT FROM source.goods_receipt_id THEN RAISE EXCEPTION 'Wrong reversal origin lineage' USING ERRCODE='23514'; END IF;
  ELSE
    SELECT * INTO parent FROM goods_receipts WHERE company_id=NEW.company_id AND id=NEW.goods_receipt_id;
    SELECT * INTO location FROM stock_locations WHERE company_id=NEW.company_id AND id=NEW.stock_location_id;
    IF (NEW.condition='GOOD' AND (location.location_type<>'WAREHOUSE' OR location.warehouse_id IS DISTINCT FROM parent.warehouse_id)) OR
       (NEW.condition='DAMAGED' AND (location.location_type NOT IN ('QUARANTINE','DAMAGED') OR location.sellable OR (location.branch_id IS NOT NULL AND location.branch_id IS DISTINCT FROM parent.branch_id))) THEN
      RAISE EXCEPTION 'Wrong receipt condition/location lineage' USING ERRCODE='23514';
    END IF;
    IF parent.purchase_order_id IS NOT NULL THEN
      SELECT * INTO source FROM purchase_order_items WHERE company_id=NEW.company_id AND id=NEW.purchase_order_item_id;
      IF source.id IS NULL OR source.purchase_order_id IS DISTINCT FROM parent.purchase_order_id OR source.sku_id IS DISTINCT FROM NEW.sku_id OR source.unit_id IS DISTINCT FROM NEW.unit_id OR source.sku_unit_id IS DISTINCT FROM NEW.sku_unit_id OR source.conversion_to_base IS DISTINCT FROM NEW.conversion_to_base THEN
        RAISE EXCEPTION 'Wrong receipt PO/SKU/unit lineage' USING ERRCODE='23514';
      END IF;
    ELSIF NEW.purchase_order_item_id IS NOT NULL THEN RAISE EXCEPTION 'Non-PO receipt has PO line' USING ERRCODE='23514';
    ELSE
      SELECT * INTO source FROM sku_units WHERE company_id=NEW.company_id AND id=NEW.sku_unit_id;
      IF source.sku_id IS DISTINCT FROM NEW.sku_id OR source.unit_id IS DISTINCT FROM NEW.unit_id OR source.conversion_to_base IS DISTINCT FROM NEW.conversion_to_base THEN
        RAISE EXCEPTION 'Wrong non-PO SKU/unit lineage' USING ERRCODE='23514';
      END IF;
    END IF;
  END IF; RETURN NEW;
END; $$;
CREATE TRIGGER goods_receipt_items_lineage BEFORE INSERT OR UPDATE ON goods_receipt_items FOR EACH ROW EXECUTE FUNCTION f4_check_lineage();
CREATE TRIGGER goods_receipt_reversal_items_lineage BEFORE INSERT OR UPDATE ON goods_receipt_reversal_items FOR EACH ROW EXECUTE FUNCTION f4_check_lineage();

CREATE FUNCTION f4_check_header_context() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE warehouse record; source record;
BEGIN
  IF TG_TABLE_NAME IN ('purchase_orders','goods_receipts') THEN
    SELECT * INTO warehouse FROM warehouses WHERE company_id=NEW.company_id AND id=NEW.warehouse_id;
    IF warehouse.branch_id IS DISTINCT FROM NEW.branch_id THEN
      RAISE EXCEPTION 'Purchasing warehouse/branch ownership differs' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_TABLE_NAME IN ('goods_receipts','supplier_invoices') THEN
   IF NEW.purchase_order_id IS NOT NULL THEN
    SELECT * INTO source FROM purchase_orders WHERE company_id=NEW.company_id AND id=NEW.purchase_order_id;
    IF source.branch_id IS DISTINCT FROM NEW.branch_id OR source.supplier_id IS DISTINCT FROM NEW.supplier_id THEN
      RAISE EXCEPTION 'Purchasing PO/supplier/branch lineage differs' USING ERRCODE='23514';
    END IF;
    IF TG_TABLE_NAME='goods_receipts' THEN
     IF source.warehouse_id IS DISTINCT FROM NEW.warehouse_id THEN
       RAISE EXCEPTION 'Receipt destination differs from PO' USING ERRCODE='23514';
     END IF;
    END IF;
   END IF;
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER purchase_orders_context BEFORE INSERT OR UPDATE ON purchase_orders FOR EACH ROW EXECUTE FUNCTION f4_check_header_context();
CREATE TRIGGER goods_receipts_context BEFORE INSERT OR UPDATE ON goods_receipts FOR EACH ROW EXECUTE FUNCTION f4_check_header_context();
CREATE TRIGGER supplier_invoices_context BEFORE INSERT OR UPDATE ON supplier_invoices FOR EACH ROW EXECUTE FUNCTION f4_check_header_context();

-- System permission catalog only. Deliberately no role_permissions insert.
INSERT INTO permissions(id,code,module,action,description,sensitive,created_by,updated_by)
SELECT ('10000000-0000-4000-8000-' || lpad((70+ordinality)::text,12,'0'))::uuid,
  code,regexp_replace(code,'\.[^.]+$',''),split_part(code,'.',3),'F4 Purchasing Core: ' || code,
  code NOT LIKE '%.read',NULL,NULL
FROM unnest(ARRAY['master.supplier.read','master.supplier.create','master.supplier.update','master.supplier.deactivate',
  'master.supplier_contact.read','master.supplier_contact.create','master.supplier_contact.update','master.supplier_contact.deactivate',
  'purchase.order.read','purchase.order.create','purchase.order.update','purchase.order.submit','purchase.order.send',
  'purchase.order.close','purchase.order.cancel','purchase.order.approve','purchase.receipt.read','purchase.receipt.create',
  'purchase.receipt.post','purchase.receipt.reverse','purchase.receipt.non_po','purchase.receipt.over_receive',
  'payable.invoice.read','payable.invoice.create','payable.invoice.post']) WITH ORDINALITY AS catalog(code,ordinality);
