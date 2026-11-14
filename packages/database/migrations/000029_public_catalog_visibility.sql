-- PUB-ADM-DB-001 / PUB-AC-002/003/012. Additive canonical opt-in only.
-- No business data, publication, price, role, permission assignment, or hostname seed.
ALTER TABLE products
  ADD COLUMN public_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN public_slug varchar(220),
  ADD COLUMN public_name varchar(200),
  ADD COLUMN public_description text,
  ADD COLUMN seo_title varchar(160),
  ADD COLUMN seo_description varchar(320),
  ADD COLUMN public_sort_order integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT products_public_slug_ck CHECK (
    public_slug IS NULL OR public_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
  ),
  ADD CONSTRAINT products_published_slug_required_ck CHECK (
    NOT public_enabled OR public_slug IS NOT NULL
  );
CREATE UNIQUE INDEX products_public_slug_uq ON products(company_id, public_slug)
  WHERE public_slug IS NOT NULL;
CREATE INDEX products_public_order_idx ON products(company_id,public_sort_order,public_slug)
  WHERE public_enabled AND active AND deleted_at IS NULL;
ALTER TABLE product_skus ADD COLUMN public_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE branches
  ADD COLUMN public_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN public_whatsapp varchar(32),
  ADD COLUMN public_map_url text,
  ADD COLUMN business_hours_json jsonb;

CREATE FUNCTION enforce_public_slug_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Draft slugs remain editable. Published URLs require an approved redirect/migration.
  IF (OLD.public_enabled OR EXISTS (
    SELECT 1 FROM audit_logs a WHERE a.company_id=OLD.company_id AND a.entity_id=OLD.id
      AND a.action='public.product.published'
  )) AND NEW.public_slug IS DISTINCT FROM OLD.public_slug THEN
    RAISE EXCEPTION 'Published public slugs cannot change without an approved redirect migration'
      USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER products_public_slug_history BEFORE UPDATE OF public_slug ON products
  FOR EACH ROW EXECUTE FUNCTION enforce_public_slug_history();
