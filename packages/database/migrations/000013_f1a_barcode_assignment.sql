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

  IF OLD.unit_id = base_unit AND NOT (
    OLD.barcode IS NULL
    AND NEW.barcode IS NOT NULL
    AND NEW.id = OLD.id
    AND NEW.company_id = OLD.company_id
    AND NEW.created_at = OLD.created_at
    AND NEW.created_by = OLD.created_by
    AND NEW.deleted_at IS NOT DISTINCT FROM OLD.deleted_at
    AND NEW.sku_id = OLD.sku_id
    AND NEW.unit_id = OLD.unit_id
    AND NEW.conversion_to_base = OLD.conversion_to_base
    AND NEW.allow_sales = OLD.allow_sales
    AND NEW.allow_purchase = OLD.allow_purchase
    AND NEW.revision_no = OLD.revision_no
    AND NEW.effective_from = OLD.effective_from
    AND NEW.effective_to IS NOT DISTINCT FROM OLD.effective_to
    AND NEW.supersedes_sku_unit_id IS NOT DISTINCT FROM OLD.supersedes_sku_unit_id
    AND NEW.active = OLD.active
  ) THEN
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
    OR (OLD.barcode IS NOT NULL AND NEW.barcode IS DISTINCT FROM OLD.barcode)
    OR NEW.allow_sales IS DISTINCT FROM OLD.allow_sales
    OR NEW.allow_purchase IS DISTINCT FROM OLD.allow_purchase
    OR NEW.revision_no IS DISTINCT FROM OLD.revision_no
    OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
    OR NEW.supersedes_sku_unit_id IS DISTINCT FROM OLD.supersedes_sku_unit_id
    OR (OLD.effective_to IS NOT NULL AND NEW.effective_to IS DISTINCT FROM OLD.effective_to)
    OR (OLD.active = false AND NEW.active IS DISTINCT FROM OLD.active)
    OR (OLD.active = true AND NEW.active = false AND NEW.effective_to IS NULL)
  THEN
    RAISE EXCEPTION 'SKU unit revisions are immutable except one-way end-dating/deactivation and one-time barcode assignment'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION register_sku_unit_barcode() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.barcode IS NOT NULL THEN
    INSERT INTO barcode_registry(
      id, company_id, barcode, target_type, sku_unit_id, created_by
    ) VALUES (
      gen_random_uuid(), NEW.company_id, NEW.barcode, 'SKU_UNIT', NEW.id,
      COALESCE(NEW.updated_by, NEW.created_by)
    );
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER sku_units_register_barcode_on_assignment
AFTER UPDATE OF barcode ON sku_units
FOR EACH ROW
WHEN (OLD.barcode IS NULL AND NEW.barcode IS NOT NULL)
EXECUTE FUNCTION register_sku_unit_barcode();
