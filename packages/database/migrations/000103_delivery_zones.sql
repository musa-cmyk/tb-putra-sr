-- ZONE-01 (Owner 2026-12-07, provisional answer Z-1 in TBPSR_CLIENT_QUESTIONS): delivery fee by zone.
-- The Owner sets zones once (name, villages/districts it covers, fee). The cashier picks the zone on a
-- DELIVERY sale; its fee is filled in and kept as a snapshot.
-- The cashier may raise the fee freely; a fee below the zone fee needs sales.delivery_fee.below_zone
-- (Pemeriksa/Pemilik). Additive only; sales without a zone behave exactly as before (manual fee).

INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000957','master.delivery_zone.read','master','delivery_zone.read','Lihat zona ongkir',false),
('5a1e0000-0000-4000-8000-000000000958','master.delivery_zone.manage','master','delivery_zone.manage','Atur zona ongkir dan tarifnya',true),
('5a1e0000-0000-4000-8000-000000000959','sales.delivery_fee.below_zone','sales','delivery_fee.below_zone','Ongkir di bawah tarif zona (Pemeriksa)',true)
ON CONFLICT(code) DO NOTHING;

CREATE TABLE delivery_zones (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  name varchar(80) NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 80),
  areas varchar(1000) NOT NULL DEFAULT '',
  fee numeric(19,2) NOT NULL CHECK(fee>=0 AND fee<=1000000000),
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  UNIQUE(company_id,id),
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX delivery_zones_name_uq ON delivery_zones(company_id,lower(btrim(name)));

-- Zones are never deleted (sales keep pointing at them); they are deactivated instead.
CREATE FUNCTION guard_delivery_zone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Delivery zones are deactivated, not deleted' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' AND (NEW.id<>OLD.id OR NEW.company_id<>OLD.company_id OR NEW.created_by<>OLD.created_by
      OR NEW.created_at<>OLD.created_at OR NEW.version_no<>OLD.version_no+1) THEN
    RAISE EXCEPTION 'Delivery zone lineage is immutable and its version moves by one' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER delivery_zones_guard BEFORE UPDATE OR DELETE ON delivery_zones
  FOR EACH ROW EXECUTE FUNCTION guard_delivery_zone();

ALTER TABLE sales_orders ADD COLUMN delivery_zone_id uuid, ADD COLUMN delivery_zone_fee numeric(19,2);
ALTER TABLE sales_orders ADD CONSTRAINT sales_orders_delivery_zone_fk
  FOREIGN KEY(company_id,delivery_zone_id) REFERENCES delivery_zones(company_id,id) ON DELETE RESTRICT;
ALTER TABLE sales_orders ADD CONSTRAINT sales_orders_delivery_zone_shape CHECK(
  (delivery_zone_id IS NULL)=(delivery_zone_fee IS NULL)
  AND (delivery_zone_id IS NULL OR fulfillment_type='DELIVERY'));
