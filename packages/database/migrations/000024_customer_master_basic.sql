-- PRD-ADM-001/002, BR-02.01/02/06/12; owner K-CUS-01..05.
-- Structure and permission catalog only. No customer/type/role/policy seeds.
CREATE TABLE customer_types (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code varchar(32) NOT NULL CHECK(length(btrim(code)) > 0),
  name varchar(96) NOT NULL CHECK(length(btrim(name)) > 0),
  default_payment_term_days integer NOT NULL DEFAULT 0 CHECK(default_payment_term_days >= 0),
  credit_allowed boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true, version_no integer NOT NULL DEFAULT 1 CHECK(version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid, deleted_at timestamptz,
  UNIQUE(company_id,id), UNIQUE(company_id,code),
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX customer_types_credit_idx ON customer_types(company_id,credit_allowed,active);
CREATE TABLE customers (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  customer_no varchar(48) NOT NULL CHECK(length(btrim(customer_no)) > 0),
  customer_type_id uuid NOT NULL, name varchar(200) NOT NULL CHECK(length(btrim(name)) > 0),
  alias varchar(200), phone varchar(32), email varchar(160), tax_number varchar(64),
  identity_number_encrypted text,
  -- Sensitive tax identity uses the existing authenticated encryption envelope;
  -- never put plaintext into the canonical nullable compatibility column.
  tax_number_ciphertext bytea, tax_number_key_id varchar(96),
  name_match text NOT NULL, alias_match text, phone_match varchar(32),
  email_match varchar(160), tax_match_hmac char(64),
  default_payment_term_days integer NOT NULL DEFAULT 0 CHECK(default_payment_term_days >= 0),
  active boolean NOT NULL DEFAULT true, version_no integer NOT NULL DEFAULT 1 CHECK(version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid, deleted_at timestamptz,
  UNIQUE(company_id,id), UNIQUE(company_id,customer_no), CHECK(tax_number IS NULL),
  CHECK((tax_number_ciphertext IS NULL) = (tax_number_key_id IS NULL)),
  CHECK((tax_number_ciphertext IS NULL) = (tax_match_hmac IS NULL)),
  FOREIGN KEY(company_id,customer_type_id) REFERENCES customer_types(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX customers_name_idx ON customers(company_id,name,id);
CREATE INDEX customers_phone_idx ON customers(company_id,phone);
CREATE INDEX customers_tax_idx ON customers(company_id,tax_match_hmac);
CREATE INDEX customers_type_idx ON customers(company_id,customer_type_id,active);
CREATE INDEX customers_name_match_idx ON customers(company_id,name_match);
CREATE INDEX customers_alias_match_idx ON customers(company_id,alias_match);
CREATE INDEX customers_phone_match_idx ON customers(company_id,phone_match);
CREATE INDEX customers_email_match_idx ON customers(company_id,email_match);
CREATE FUNCTION customer_master_lineage_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Customer master hard deletion is unavailable' USING ERRCODE='23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.company_id IS DISTINCT FROM OLD.company_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Customer master lineage is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customers_lineage_guard BEFORE UPDATE OR DELETE ON customers
  FOR EACH ROW EXECUTE FUNCTION customer_master_lineage_guard();
CREATE TRIGGER customer_types_lineage_guard BEFORE UPDATE OR DELETE ON customer_types
  FOR EACH ROW EXECUTE FUNCTION customer_master_lineage_guard();
INSERT INTO permissions(id,code,module,action,description,sensitive)
SELECT gen_random_uuid(), prefix || '.' || action, prefix, action, 'Customer master ' || action, true
FROM (VALUES('master.customer_type'),('master.customer')) AS resources(prefix)
CROSS JOIN (VALUES('read'),('create'),('update')) AS actions(action)
ON CONFLICT(code) DO NOTHING;
