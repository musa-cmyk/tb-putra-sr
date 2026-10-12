-- SAL-01/03: struktur canonical untuk fondasi baca lokal.
-- Tidak membuat transaksi contoh, permission/grant, policy, pajak atau format nomor usaha.
CREATE TABLE sales_orders (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL, counter_id uuid, customer_id uuid, cashier_id uuid, sales_person_id uuid,
  document_no varchar(64) NOT NULL CHECK(length(btrim(document_no))>0),
  status varchar(32) NOT NULL CHECK(status IN ('DRAFT','RETURNED','PENDING_APPROVAL','CONFIRMED','APPROVED','POSTED','LOCKED','CANCELLED','VOID')),
  order_at timestamptz NOT NULL, fulfillment_type varchar(16) NOT NULL CHECK(fulfillment_type IN ('PICKUP','DELIVERY')),
  currency_code char(3) NOT NULL DEFAULT 'IDR',
  subtotal numeric(19,2) NOT NULL CHECK(subtotal>=0), discount_total numeric(19,2) NOT NULL CHECK(discount_total>=0),
  tax_total numeric(19,2) NOT NULL CHECK(tax_total>=0), fee_total numeric(19,2) NOT NULL CHECK(fee_total>=0),
  grand_total numeric(19,2) NOT NULL CHECK(grand_total>=0),
  payment_status varchar(16) NOT NULL CHECK(length(btrim(payment_status))>0),
  notes text, idempotency_key varchar(96), version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  posted_at timestamptz, posted_by uuid, cancelled_at timestamptz, cancelled_by uuid, cancel_reason_code_id uuid,
  UNIQUE(company_id,id), UNIQUE(company_id,document_no),
  CHECK(grand_total=subtotal-discount_total+tax_total+fee_total),
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,branch_id,counter_id) REFERENCES counters(company_id,branch_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,cashier_id) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sales_person_id) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,posted_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,cancelled_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,cancel_reason_code_id) REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX sales_orders_idempotency_uq ON sales_orders(company_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX sales_orders_branch_date_idx ON sales_orders(company_id,branch_id,order_at,id);
CREATE INDEX sales_orders_customer_date_idx ON sales_orders(company_id,customer_id,order_at,id);
CREATE INDEX sales_orders_status_idx ON sales_orders(company_id,status,payment_status,id);

CREATE TABLE sales_order_items (
  id uuid PRIMARY KEY, company_id uuid NOT NULL, sales_order_id uuid NOT NULL, line_no integer NOT NULL CHECK(line_no>0),
  sku_id uuid NOT NULL, stock_location_id uuid NOT NULL, unit_id uuid NOT NULL,
  qty numeric(19,4) NOT NULL CHECK(qty>0), conversion_to_base numeric(19,8) NOT NULL CHECK(conversion_to_base>0),
  qty_base numeric(19,4) NOT NULL CHECK(qty_base>0),
  list_price numeric(19,2) NOT NULL CHECK(list_price>=0), selling_price numeric(19,2) NOT NULL CHECK(selling_price>=0),
  minimum_price_snapshot numeric(19,2) NOT NULL CHECK(minimum_price_snapshot>=0),
  discount_amount numeric(19,2) NOT NULL CHECK(discount_amount>=0), tax_amount numeric(19,2) NOT NULL CHECK(tax_amount>=0),
  line_total numeric(19,2) NOT NULL CHECK(line_total>=0), cost_snapshot numeric(19,6),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,id), UNIQUE(sales_order_id,line_no), CHECK(qty_base=qty*conversion_to_base),
  FOREIGN KEY(company_id,sales_order_id) REFERENCES sales_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sku_id) REFERENCES product_skus(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,stock_location_id) REFERENCES stock_locations(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,unit_id) REFERENCES units(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX sales_order_items_parent_idx ON sales_order_items(company_id,sales_order_id,line_no);
CREATE INDEX sales_order_items_stock_idx ON sales_order_items(company_id,sku_id,stock_location_id);

CREATE TABLE sales_order_adjustments (
  id uuid PRIMARY KEY, company_id uuid NOT NULL, sales_order_id uuid NOT NULL, line_no integer NOT NULL CHECK(line_no>0),
  adjustment_type varchar(16) NOT NULL CHECK(adjustment_type IN ('DISCOUNT','TAX','FEE')),
  code varchar(48) NOT NULL, calculation_type varchar(16) NOT NULL, rate numeric(19,6),
  amount numeric(19,2) NOT NULL, reason_code_id uuid, created_at timestamptz NOT NULL DEFAULT now(),
  CHECK((adjustment_type='DISCOUNT' AND amount<=0) OR (adjustment_type IN ('TAX','FEE') AND amount>=0)),
  UNIQUE(company_id,id), UNIQUE(sales_order_id,line_no),
  FOREIGN KEY(company_id,sales_order_id) REFERENCES sales_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,reason_code_id) REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX sales_order_adjustments_parent_idx ON sales_order_adjustments(company_id,sales_order_id,line_no);
CREATE INDEX sales_order_adjustments_type_idx ON sales_order_adjustments(company_id,sales_order_id,adjustment_type);

-- Belum ada writer Sales terdaftar. State transition/posting tetap ditutup;
-- fase writer berikut harus menambah command yang memvalidasi seluruh prerequisite.
CREATE FUNCTION guard_sales_read_foundation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_status text; parent_branch uuid; location_branch uuid; location_kind text;
BEGIN
  IF TG_TABLE_NAME='sales_orders' THEN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'sales history is preserved' USING ERRCODE='23514'; END IF;
    IF TG_OP='INSERT' AND NEW.status<>'DRAFT' THEN RAISE EXCEPTION 'sales writer is unavailable' USING ERRCODE='23514'; END IF;
    IF TG_OP='UPDATE' AND (OLD.status NOT IN ('DRAFT','RETURNED') OR NEW.status<>OLD.status
      OR NEW.id<>OLD.id OR NEW.company_id<>OLD.company_id OR NEW.branch_id<>OLD.branch_id
      OR NEW.document_no<>OLD.document_no OR NEW.created_by<>OLD.created_by OR NEW.created_at<>OLD.created_at) THEN
      RAISE EXCEPTION 'sales writer is unavailable or immutable identity changed' USING ERRCODE='23514';
    END IF;
    IF NEW.posted_at IS NOT NULL OR NEW.posted_by IS NOT NULL THEN RAISE EXCEPTION 'sales posting is unavailable' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  SELECT status,branch_id INTO parent_status,parent_branch FROM sales_orders
    WHERE company_id=COALESCE(NEW.company_id,OLD.company_id) AND id=COALESCE(NEW.sales_order_id,OLD.sales_order_id) FOR SHARE;
  IF parent_status IS NULL OR parent_status NOT IN ('DRAFT','RETURNED') THEN
    RAISE EXCEPTION 'sales lines are immutable' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  IF TG_OP='UPDATE' AND (NEW.id<>OLD.id OR NEW.company_id<>OLD.company_id OR NEW.sales_order_id<>OLD.sales_order_id OR NEW.created_at<>OLD.created_at) THEN
    RAISE EXCEPTION 'sales line identity is immutable' USING ERRCODE='23514';
  END IF;
  IF TG_TABLE_NAME='sales_order_items' THEN
    SELECT branch_id,location_type INTO location_branch,location_kind FROM stock_locations WHERE company_id=NEW.company_id AND id=NEW.stock_location_id;
    IF location_kind<>'WAREHOUSE' OR location_branch IS DISTINCT FROM parent_branch THEN
      RAISE EXCEPTION 'sales source belongs to another branch' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_orders_read_foundation_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_orders FOR EACH ROW EXECUTE FUNCTION guard_sales_read_foundation();
CREATE TRIGGER sales_order_items_read_foundation_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_order_items FOR EACH ROW EXECUTE FUNCTION guard_sales_read_foundation();
CREATE TRIGGER sales_order_adjustments_read_foundation_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_order_adjustments FOR EACH ROW EXECUTE FUNCTION guard_sales_read_foundation();
