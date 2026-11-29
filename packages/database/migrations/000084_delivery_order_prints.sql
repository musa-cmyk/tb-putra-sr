-- DLV-02c: cetak surat jalan A5. Workflow 03-E §13 (printed from the delivery order, never from a
-- free-form print UI; minimum content; A5/half-page template; reprint keeps counter, user and
-- time; historic document never silently changes) and acceptance 03-E #13 / DLV-BR-14 (unique
-- number, audited reprint). Printing never changes the delivery order, stock or money.
-- Additive: one catalog permission (no grant) and one append-only table.
INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000933','delivery.order.print','delivery.order','print','Cetak dan cetak ulang surat jalan',false)
ON CONFLICT(code) DO NOTHING;

CREATE TABLE delivery_order_prints (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  delivery_order_id uuid NOT NULL,
  document_no varchar(64) NOT NULL,
  copy_no integer NOT NULL CHECK(copy_no>0),
  layout varchar(16) NOT NULL CHECK(layout IN ('A5')),
  reason varchar(160) CHECK(reason IS NULL OR length(btrim(reason))>0),
  printed_by uuid NOT NULL,
  printed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE(company_id,delivery_order_id,copy_no),
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,delivery_order_id) REFERENCES delivery_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,printed_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);

-- The printed number and branch must be the delivery order's own; a cancelled order is not printed.
CREATE FUNCTION guard_delivery_order_print() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d record;
BEGIN
  SELECT branch_id,document_no,status INTO d FROM delivery_orders
    WHERE company_id=NEW.company_id AND id=NEW.delivery_order_id;
  IF d IS NULL OR d.branch_id<>NEW.branch_id OR d.document_no<>NEW.document_no THEN
    RAISE EXCEPTION 'Delivery order print must match its delivery order' USING ERRCODE='23514';
  END IF;
  IF d.status='CANCELLED' THEN
    RAISE EXCEPTION 'A cancelled delivery order cannot be printed' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER delivery_order_prints_guard BEFORE INSERT ON delivery_order_prints
  FOR EACH ROW EXECUTE FUNCTION guard_delivery_order_print();
CREATE TRIGGER delivery_order_prints_append_only BEFORE UPDATE OR DELETE ON delivery_order_prints
  FOR EACH ROW EXECUTE FUNCTION reject_document_print_change();
CREATE TRIGGER delivery_order_prints_no_truncate BEFORE TRUNCATE ON delivery_order_prints
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();
