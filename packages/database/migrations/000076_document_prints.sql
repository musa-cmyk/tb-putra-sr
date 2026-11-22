-- PRINT-01 (Owner decisions 2026-11-19: NEXT-01 "Cetak struk", NEXT-03 printer thermal 80 mm).
-- Workflow 03-A §16: reprint must leave an audit trail and the document number never changes;
-- a printer failure never rolls back the sale (S11: reprint without duplicate sale).
-- Every print of a posted sales invoice is recorded here: copy 1 is the original, later copies are
-- reprints. Rows are append-only. Additive only: one catalog permission (no grant) and one table.
INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000923','sales.invoice.print','sales.invoice','print','Cetak dan cetak ulang struk penjualan',false)
ON CONFLICT(code) DO NOTHING;

CREATE TABLE document_prints (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  document_type varchar(32) NOT NULL CHECK(document_type IN ('SALES_INVOICE')),
  document_id uuid NOT NULL,
  document_no varchar(64) NOT NULL,
  copy_no integer NOT NULL CHECK(copy_no>0),
  layout varchar(16) NOT NULL CHECK(layout IN ('THERMAL_80')),
  reason varchar(160) CHECK(reason IS NULL OR length(btrim(reason))>0),
  printed_by uuid NOT NULL,
  printed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE(company_id,document_type,document_id,copy_no),
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,document_id) REFERENCES sales_invoices(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,printed_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX document_prints_document_idx ON document_prints(company_id,document_type,document_id);

CREATE FUNCTION reject_document_print_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Document print history is append-only' USING ERRCODE='23514';
END $$;
CREATE TRIGGER document_prints_append_only BEFORE UPDATE OR DELETE ON document_prints
  FOR EACH ROW EXECUTE FUNCTION reject_document_print_change();
