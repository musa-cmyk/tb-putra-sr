-- Batch 1A.2: PRD-ADM-001..003, BR-02.01..03, AC-MST-02.
-- Catalog/schema only. No grants, role changes, reasons or business seeds.
CREATE TABLE customer_contacts (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL, name varchar(160) NOT NULL CHECK(length(btrim(name)) > 0),
  role_title varchar(96), phone varchar(32), email varchar(160), is_primary boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true, version_no integer NOT NULL DEFAULT 1 CHECK(version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid, deleted_at timestamptz,
  UNIQUE(company_id,id),
  FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX customer_contacts_active_primary ON customer_contacts(company_id,customer_id)
  WHERE active AND is_primary AND deleted_at IS NULL;
CREATE INDEX customer_contacts_parent_idx ON customer_contacts(company_id,customer_id,is_primary,id);
CREATE TABLE customer_addresses (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL, address_type varchar(16) NOT NULL CHECK(address_type IN ('BILLING','DELIVERY')),
  label varchar(96) NOT NULL CHECK(length(btrim(label)) > 0),
  address_line text NOT NULL CHECK(length(btrim(address_line)) > 0),
  province varchar(96), city varchar(96), postal_code varchar(16),
  latitude numeric(10,7) CHECK(latitude BETWEEN -90 AND 90),
  longitude numeric(10,7) CHECK(longitude BETWEEN -180 AND 180),
  is_default boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true, version_no integer NOT NULL DEFAULT 1 CHECK(version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid, deleted_at timestamptz,
  UNIQUE(company_id,id),
  FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX customer_addresses_active_default ON customer_addresses(company_id,customer_id,address_type)
  WHERE active AND is_default AND deleted_at IS NULL;
CREATE INDEX customer_addresses_parent_idx ON customer_addresses(company_id,customer_id,address_type,id);
CREATE INDEX customer_addresses_city_idx ON customer_addresses(company_id,city);
CREATE FUNCTION customer_child_lineage_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'Customer child hard deletion is unavailable' USING ERRCODE='23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.company_id IS DISTINCT FROM OLD.company_id
    OR NEW.customer_id IS DISTINCT FROM OLD.customer_id OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Customer child lineage is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customer_contacts_lineage_guard BEFORE UPDATE OR DELETE ON customer_contacts
  FOR EACH ROW EXECUTE FUNCTION customer_child_lineage_guard();
CREATE TRIGGER customer_addresses_lineage_guard BEFORE UPDATE OR DELETE ON customer_addresses
  FOR EACH ROW EXECUTE FUNCTION customer_child_lineage_guard();
INSERT INTO permissions(id,code,module,action,description,sensitive)
SELECT gen_random_uuid(),prefix || '.' || action,prefix,action,'Customer master ' || action,true
FROM (VALUES('master.customer_contact'),('master.customer_address')) resources(prefix)
CROSS JOIN (VALUES('read'),('create'),('update'),('deactivate')) actions(action)
ON CONFLICT(code) DO NOTHING;
INSERT INTO permissions(id,code,module,action,description,sensitive)
SELECT gen_random_uuid(),prefix || '.deactivate',prefix,'deactivate','Customer master deactivate',true
FROM (VALUES('master.customer'),('master.customer_type')) resources(prefix)
ON CONFLICT(code) DO NOTHING;
