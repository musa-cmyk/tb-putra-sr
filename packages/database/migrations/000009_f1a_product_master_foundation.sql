CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE OR REPLACE FUNCTION canonicalize_master_code_name() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.code := upper(btrim(NEW.code));
  NEW.name := regexp_replace(btrim(normalize(NEW.name, NFC)), '\s+', ' ', 'g');
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION enforce_master_version_and_no_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% cannot be hard-deleted', TG_TABLE_NAME
      USING ERRCODE = '23514';
  END IF;
  IF NEW.version_no <> OLD.version_no + 1 THEN
    RAISE EXCEPTION '% version_no must increment by one', TG_TABLE_NAME
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TABLE categories (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  deleted_at timestamptz,
  parent_id uuid,
  code varchar(48) NOT NULL CHECK (length(code) > 0),
  name varchar(160) NOT NULL CHECK (length(name) > 0),
  path_cache text,
  CONSTRAINT categories_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT categories_code_uq UNIQUE (company_id, code),
  CONSTRAINT categories_name_uq UNIQUE (company_id, name),
  CONSTRAINT categories_parent_fk FOREIGN KEY (company_id, parent_id)
    REFERENCES categories(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT categories_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT categories_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT categories_not_self_parent_ck CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE INDEX categories_parent_idx ON categories (company_id, parent_id);
CREATE INDEX categories_name_idx ON categories (company_id, name);

CREATE TRIGGER categories_canonicalize
BEFORE INSERT OR UPDATE OF code, name ON categories
FOR EACH ROW EXECUTE FUNCTION canonicalize_master_code_name();

CREATE OR REPLACE FUNCTION enforce_category_hierarchy() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  has_cycle boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'category-hierarchy:' || NEW.company_id::text,
    0
  ));
  IF NEW.parent_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM categories parent
    WHERE parent.company_id = NEW.company_id
      AND parent.id = NEW.parent_id
      AND parent.active = true
      AND parent.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'a new category hierarchy link requires an active parent category'
      USING ERRCODE = '23514';
  END IF;
  WITH RECURSIVE ancestors AS (
    SELECT category.id, category.parent_id
    FROM categories category
    WHERE category.company_id = NEW.company_id AND category.id = NEW.parent_id
    UNION ALL
    SELECT category.id, category.parent_id
    FROM categories category
    JOIN ancestors ON ancestors.parent_id = category.id
    WHERE category.company_id = NEW.company_id
  )
  SELECT EXISTS(SELECT 1 FROM ancestors WHERE id = NEW.id) INTO has_cycle;
  IF has_cycle THEN
    RAISE EXCEPTION 'category hierarchy must not contain a cycle'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER categories_hierarchy_guard
BEFORE INSERT OR UPDATE OF company_id, parent_id ON categories
FOR EACH ROW EXECUTE FUNCTION enforce_category_hierarchy();

CREATE TRIGGER categories_version_delete_guard
BEFORE UPDATE OR DELETE ON categories
FOR EACH ROW EXECUTE FUNCTION enforce_master_version_and_no_delete();

CREATE TABLE brands (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  deleted_at timestamptz,
  code varchar(48) NOT NULL CHECK (length(code) > 0),
  name varchar(160) NOT NULL CHECK (length(name) > 0),
  description text,
  CONSTRAINT brands_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT brands_code_uq UNIQUE (company_id, code),
  CONSTRAINT brands_name_uq UNIQUE (company_id, name),
  CONSTRAINT brands_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT brands_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT
);

CREATE INDEX brands_name_idx ON brands (company_id, name);

CREATE TRIGGER brands_canonicalize
BEFORE INSERT OR UPDATE OF code, name ON brands
FOR EACH ROW EXECUTE FUNCTION canonicalize_master_code_name();

CREATE TRIGGER brands_version_delete_guard
BEFORE UPDATE OR DELETE ON brands
FOR EACH ROW EXECUTE FUNCTION enforce_master_version_and_no_delete();

CREATE TABLE units (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  deleted_at timestamptz,
  code varchar(24) NOT NULL CHECK (length(code) > 0),
  name varchar(80) NOT NULL CHECK (length(name) > 0),
  dimension varchar(32) NOT NULL CHECK (length(btrim(dimension)) > 0),
  decimal_scale smallint NOT NULL DEFAULT 4,
  CONSTRAINT units_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT units_code_uq UNIQUE (company_id, code),
  CONSTRAINT units_name_uq UNIQUE (company_id, name),
  CONSTRAINT units_decimal_scale_ck CHECK (decimal_scale BETWEEN 0 AND 4),
  CONSTRAINT units_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT units_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT
);

CREATE INDEX units_dimension_idx ON units (company_id, dimension);

CREATE TRIGGER units_canonicalize
BEFORE INSERT OR UPDATE OF code, name ON units
FOR EACH ROW EXECUTE FUNCTION canonicalize_master_code_name();

CREATE TRIGGER units_version_delete_guard
BEFORE UPDATE OR DELETE ON units
FOR EACH ROW EXECUTE FUNCTION enforce_master_version_and_no_delete();

CREATE TABLE products (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  deleted_at timestamptz,
  code varchar(48) NOT NULL CHECK (length(code) > 0),
  name varchar(200) NOT NULL CHECK (length(name) > 0),
  alias varchar(200),
  category_id uuid NOT NULL,
  brand_id uuid,
  description text,
  CONSTRAINT products_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT products_code_uq UNIQUE (company_id, code),
  CONSTRAINT products_category_fk FOREIGN KEY (company_id, category_id)
    REFERENCES categories(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT products_brand_fk FOREIGN KEY (company_id, brand_id)
    REFERENCES brands(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT products_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT products_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT
);

CREATE INDEX products_category_active_idx ON products (company_id, category_id, active);
CREATE INDEX products_brand_idx ON products (company_id, brand_id);
CREATE INDEX products_name_idx ON products (company_id, name);

CREATE TRIGGER products_canonicalize
BEFORE INSERT OR UPDATE OF code, name ON products
FOR EACH ROW EXECUTE FUNCTION canonicalize_master_code_name();

CREATE OR REPLACE FUNCTION enforce_product_active_references() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM categories category
    WHERE category.company_id = NEW.company_id
      AND category.id = NEW.category_id
      AND category.active = true
      AND category.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'a product requires an active category in the same company'
      USING ERRCODE = '23514';
  END IF;
  IF NEW.brand_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM brands brand
    WHERE brand.company_id = NEW.company_id
      AND brand.id = NEW.brand_id
      AND brand.active = true
      AND brand.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'a product brand must be active and in the same company'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER products_active_references
BEFORE INSERT OR UPDATE OF company_id, category_id, brand_id ON products
FOR EACH ROW EXECUTE FUNCTION enforce_product_active_references();

CREATE TRIGGER products_version_delete_guard
BEFORE UPDATE OR DELETE ON products
FOR EACH ROW EXECUTE FUNCTION enforce_master_version_and_no_delete();

CREATE TABLE product_skus (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  deleted_at timestamptz,
  product_id uuid NOT NULL,
  sku varchar(64) NOT NULL CHECK (length(sku) > 0),
  barcode varchar(64),
  base_unit_id uuid NOT NULL,
  purchase_enabled boolean NOT NULL DEFAULT true,
  sales_enabled boolean NOT NULL DEFAULT true,
  min_stock_default numeric(19,4) NOT NULL DEFAULT 0,
  max_stock_default numeric(19,4),
  CONSTRAINT product_skus_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT product_skus_sku_uq UNIQUE (company_id, sku),
  CONSTRAINT product_skus_product_fk FOREIGN KEY (company_id, product_id)
    REFERENCES products(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT product_skus_base_unit_fk FOREIGN KEY (company_id, base_unit_id)
    REFERENCES units(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT product_skus_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT product_skus_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT product_skus_barcode_not_empty_ck CHECK (
    barcode IS NULL OR length(barcode) > 0
  ),
  CONSTRAINT product_skus_stock_bounds_ck CHECK (
    min_stock_default >= 0
    AND (max_stock_default IS NULL OR max_stock_default >= min_stock_default)
  )
);

CREATE INDEX product_skus_product_idx ON product_skus (company_id, product_id);
CREATE INDEX product_skus_barcode_idx ON product_skus (company_id, barcode);
CREATE INDEX product_skus_sales_enabled_idx ON product_skus (company_id, sales_enabled);

CREATE OR REPLACE FUNCTION canonicalize_product_sku() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.sku := upper(btrim(NEW.sku));
  IF NEW.barcode IS NOT NULL THEN
    NEW.barcode := btrim(NEW.barcode);
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.base_unit_id IS DISTINCT FROM OLD.base_unit_id THEN
      RAISE EXCEPTION 'product_skus.base_unit_id is immutable in F1-A'
        USING ERRCODE = '23514';
    END IF;
    IF OLD.barcode IS NOT NULL AND NEW.barcode IS DISTINCT FROM OLD.barcode THEN
      RAISE EXCEPTION 'assigned barcodes cannot be changed or removed'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER product_skus_canonicalize
BEFORE INSERT OR UPDATE OF sku, barcode, base_unit_id ON product_skus
FOR EACH ROW EXECUTE FUNCTION canonicalize_product_sku();

CREATE OR REPLACE FUNCTION enforce_product_sku_active_references() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM products product
    WHERE product.company_id = NEW.company_id
      AND product.id = NEW.product_id
      AND product.active = true
      AND product.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'a SKU requires an active product in the same company'
      USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM units unit
    WHERE unit.company_id = NEW.company_id
      AND unit.id = NEW.base_unit_id
      AND unit.active = true
      AND unit.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'a SKU requires an active base unit in the same company'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER product_skus_active_references
BEFORE INSERT OR UPDATE OF company_id, product_id, base_unit_id ON product_skus
FOR EACH ROW EXECUTE FUNCTION enforce_product_sku_active_references();

CREATE TRIGGER product_skus_version_delete_guard
BEFORE UPDATE OR DELETE ON product_skus
FOR EACH ROW EXECUTE FUNCTION enforce_master_version_and_no_delete();

CREATE TABLE sku_units (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  deleted_at timestamptz,
  sku_id uuid NOT NULL,
  unit_id uuid NOT NULL,
  conversion_to_base numeric(19,8) NOT NULL,
  barcode varchar(64),
  allow_sales boolean NOT NULL DEFAULT true,
  allow_purchase boolean NOT NULL DEFAULT true,
  revision_no integer NOT NULL DEFAULT 1,
  effective_from timestamptz NOT NULL,
  effective_to timestamptz,
  supersedes_sku_unit_id uuid,
  CONSTRAINT sku_units_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT sku_units_lineage_revision_uq UNIQUE (company_id, sku_id, unit_id, revision_no),
  CONSTRAINT sku_units_supersedes_uq UNIQUE (company_id, supersedes_sku_unit_id),
  CONSTRAINT sku_units_sku_fk FOREIGN KEY (company_id, sku_id)
    REFERENCES product_skus(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT sku_units_unit_fk FOREIGN KEY (company_id, unit_id)
    REFERENCES units(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT sku_units_supersedes_fk FOREIGN KEY (company_id, supersedes_sku_unit_id)
    REFERENCES sku_units(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT sku_units_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT sku_units_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT sku_units_conversion_positive_ck CHECK (conversion_to_base > 0),
  CONSTRAINT sku_units_revision_positive_ck CHECK (revision_no > 0),
  CONSTRAINT sku_units_effective_range_ck CHECK (
    effective_to IS NULL OR effective_to > effective_from
  ),
  CONSTRAINT sku_units_barcode_not_empty_ck CHECK (
    barcode IS NULL OR length(barcode) > 0
  ),
  CONSTRAINT sku_units_supersedes_self_ck CHECK (
    supersedes_sku_unit_id IS NULL OR supersedes_sku_unit_id <> id
  ),
  CONSTRAINT sku_units_effective_no_overlap_excl EXCLUDE USING gist (
    company_id WITH =,
    sku_id WITH =,
    unit_id WITH =,
    tstzrange(effective_from, effective_to, '[)') WITH &&
  )
);

CREATE INDEX sku_units_sku_idx ON sku_units (company_id, sku_id);
CREATE INDEX sku_units_unit_idx ON sku_units (company_id, unit_id);
CREATE INDEX sku_units_barcode_idx ON sku_units (company_id, barcode);
CREATE INDEX sku_units_effective_lookup_idx
  ON sku_units (company_id, sku_id, unit_id, effective_from DESC, revision_no DESC);

CREATE OR REPLACE FUNCTION enforce_sku_unit_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  base_unit uuid;
  prior sku_units%ROWTYPE;
BEGIN
  IF NEW.barcode IS NOT NULL THEN
    NEW.barcode := btrim(NEW.barcode);
  END IF;

  SELECT sku.base_unit_id INTO base_unit
  FROM product_skus sku
  WHERE sku.company_id = NEW.company_id AND sku.id = NEW.sku_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sku unit must reference a SKU in the same company'
      USING ERRCODE = '23503';
  END IF;

  IF NEW.unit_id = base_unit THEN
    IF NEW.conversion_to_base <> 1.00000000
      OR NEW.revision_no <> 1
      OR NEW.supersedes_sku_unit_id IS NOT NULL
      OR NEW.effective_to IS NOT NULL
      OR NOT NEW.active
      OR NEW.deleted_at IS NOT NULL
    THEN
      RAISE EXCEPTION 'base SKU unit must be the immutable open revision 1 with factor 1.00000000'
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.conversion_to_base = 1.00000000 THEN
    RAISE EXCEPTION 'only the base SKU unit may have factor 1.00000000'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (
      SELECT 1 FROM product_skus sku
      WHERE sku.company_id = NEW.company_id
        AND sku.id = NEW.sku_id
        AND sku.active = true
        AND sku.deleted_at IS NULL
    ) OR NOT EXISTS (
      SELECT 1 FROM units unit
      WHERE unit.company_id = NEW.company_id
        AND unit.id = NEW.unit_id
        AND unit.active = true
        AND unit.deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'a SKU-unit revision requires active SKU and unit references'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.revision_no = 1 THEN
      IF NEW.supersedes_sku_unit_id IS NOT NULL THEN
        RAISE EXCEPTION 'revision 1 must not supersede another SKU unit revision'
          USING ERRCODE = '23514';
      END IF;
    ELSE
      IF NEW.supersedes_sku_unit_id IS NULL THEN
        RAISE EXCEPTION 'later SKU unit revisions must identify the superseded revision'
          USING ERRCODE = '23514';
      END IF;
      SELECT * INTO prior
      FROM sku_units
      WHERE company_id = NEW.company_id AND id = NEW.supersedes_sku_unit_id
      FOR UPDATE;
      IF NOT FOUND
        OR prior.sku_id <> NEW.sku_id
        OR prior.unit_id <> NEW.unit_id
        OR prior.revision_no + 1 <> NEW.revision_no
        OR prior.effective_to IS DISTINCT FROM NEW.effective_from
      THEN
        RAISE EXCEPTION 'SKU unit revision lineage must be contiguous and deterministic'
          USING ERRCODE = '23514';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.unit_id = base_unit THEN
    RAISE EXCEPTION 'base SKU unit revision is immutable in F1-A'
      USING ERRCODE = '23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.company_id IS DISTINCT FROM OLD.company_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at
    OR NEW.sku_id IS DISTINCT FROM OLD.sku_id
    OR NEW.unit_id IS DISTINCT FROM OLD.unit_id
    OR NEW.conversion_to_base IS DISTINCT FROM OLD.conversion_to_base
    OR NEW.barcode IS DISTINCT FROM OLD.barcode
    OR NEW.allow_sales IS DISTINCT FROM OLD.allow_sales
    OR NEW.allow_purchase IS DISTINCT FROM OLD.allow_purchase
    OR NEW.revision_no IS DISTINCT FROM OLD.revision_no
    OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
    OR NEW.supersedes_sku_unit_id IS DISTINCT FROM OLD.supersedes_sku_unit_id
    OR (OLD.effective_to IS NOT NULL AND NEW.effective_to IS DISTINCT FROM OLD.effective_to)
    OR (OLD.active = false AND NEW.active IS DISTINCT FROM OLD.active)
    OR (OLD.active = true AND NEW.active = false AND NEW.effective_to IS NULL)
  THEN
    RAISE EXCEPTION 'SKU unit revisions are immutable except one-way end-dating/deactivation'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER sku_units_revision_guard
BEFORE INSERT OR UPDATE ON sku_units
FOR EACH ROW EXECUTE FUNCTION enforce_sku_unit_revision();

CREATE TRIGGER sku_units_version_delete_guard
BEFORE UPDATE OR DELETE ON sku_units
FOR EACH ROW EXECUTE FUNCTION enforce_master_version_and_no_delete();

CREATE OR REPLACE FUNCTION assert_sku_has_base_unit() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM sku_units unit_revision
    WHERE unit_revision.company_id = NEW.company_id
      AND unit_revision.sku_id = NEW.id
      AND unit_revision.unit_id = NEW.base_unit_id
      AND unit_revision.revision_no = 1
      AND unit_revision.conversion_to_base = 1.00000000
      AND unit_revision.active = true
      AND unit_revision.deleted_at IS NULL
      AND unit_revision.effective_to IS NULL
  ) THEN
    RAISE EXCEPTION 'SKU creation requires its base SKU-unit conversion in the same transaction'
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER product_skus_require_base_unit
AFTER INSERT OR UPDATE OF base_unit_id ON product_skus
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION assert_sku_has_base_unit();

CREATE TABLE barcode_registry (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  barcode varchar(64) NOT NULL CHECK (length(barcode) > 0),
  target_type varchar(16) NOT NULL,
  product_sku_id uuid,
  sku_unit_id uuid,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no = 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT barcode_registry_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT barcode_registry_barcode_uq UNIQUE (company_id, barcode),
  CONSTRAINT barcode_registry_target_ck CHECK (
    (target_type = 'SKU' AND product_sku_id IS NOT NULL AND sku_unit_id IS NULL)
    OR
    (target_type = 'SKU_UNIT' AND product_sku_id IS NULL AND sku_unit_id IS NOT NULL)
  ),
  CONSTRAINT barcode_registry_product_sku_fk FOREIGN KEY (company_id, product_sku_id)
    REFERENCES product_skus(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT barcode_registry_sku_unit_fk FOREIGN KEY (company_id, sku_unit_id)
    REFERENCES sku_units(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT barcode_registry_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX barcode_registry_product_sku_uq
  ON barcode_registry (company_id, product_sku_id)
  WHERE product_sku_id IS NOT NULL;
CREATE UNIQUE INDEX barcode_registry_sku_unit_uq
  ON barcode_registry (company_id, sku_unit_id)
  WHERE sku_unit_id IS NOT NULL;
CREATE INDEX barcode_registry_target_idx
  ON barcode_registry (company_id, target_type, product_sku_id, sku_unit_id);

CREATE OR REPLACE FUNCTION validate_barcode_registry_claim() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target_barcode text;
BEGIN
  NEW.barcode := btrim(NEW.barcode);
  IF NEW.target_type = 'SKU' THEN
    SELECT barcode INTO target_barcode
    FROM product_skus
    WHERE company_id = NEW.company_id AND id = NEW.product_sku_id;
  ELSIF NEW.target_type = 'SKU_UNIT' THEN
    SELECT barcode INTO target_barcode
    FROM sku_units
    WHERE company_id = NEW.company_id AND id = NEW.sku_unit_id;
  END IF;
  IF target_barcode IS NULL OR target_barcode IS DISTINCT FROM NEW.barcode THEN
    RAISE EXCEPTION 'barcode registry claim must match its canonical target barcode'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER barcode_registry_validate_claim
BEFORE INSERT ON barcode_registry
FOR EACH ROW EXECUTE FUNCTION validate_barcode_registry_claim();

CREATE OR REPLACE FUNCTION block_barcode_registry_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'barcode_registry is append-only and barcodes cannot be reused'
    USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER barcode_registry_no_update_delete
BEFORE UPDATE OR DELETE ON barcode_registry
FOR EACH ROW EXECUTE FUNCTION block_barcode_registry_mutation();

CREATE OR REPLACE FUNCTION register_product_sku_barcode() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.barcode IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.barcode IS NULL) THEN
    INSERT INTO barcode_registry(
      id, company_id, barcode, target_type, product_sku_id, created_by
    ) VALUES (
      gen_random_uuid(), NEW.company_id, NEW.barcode, 'SKU', NEW.id,
      COALESCE(NEW.updated_by, NEW.created_by)
    );
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER product_skus_register_barcode
AFTER INSERT OR UPDATE OF barcode ON product_skus
FOR EACH ROW EXECUTE FUNCTION register_product_sku_barcode();

CREATE OR REPLACE FUNCTION register_sku_unit_barcode() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.barcode IS NOT NULL THEN
    INSERT INTO barcode_registry(
      id, company_id, barcode, target_type, sku_unit_id, created_by
    ) VALUES (
      gen_random_uuid(), NEW.company_id, NEW.barcode, 'SKU_UNIT', NEW.id, NEW.created_by
    );
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER sku_units_register_barcode
AFTER INSERT ON sku_units
FOR EACH ROW EXECUTE FUNCTION register_sku_unit_barcode();
