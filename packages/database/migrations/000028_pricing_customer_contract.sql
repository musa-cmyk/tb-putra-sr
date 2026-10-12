-- K-PRC-01 / BR-03.01/02/04.09. Additive source, no history/defaults/grants/seeds.
ALTER TABLE price_lists
  ADD COLUMN customer_id uuid,
  ADD COLUMN contract_reference varchar(120),
  ADD CONSTRAINT price_lists_customer_fk FOREIGN KEY(company_id,customer_id)
    REFERENCES customers(company_id,id) ON DELETE RESTRICT,
  ADD CONSTRAINT price_lists_contract_pair CHECK(
    (customer_id IS NULL)=(contract_reference IS NULL) AND
    (customer_id IS NULL OR (customer_type_id IS NULL AND length(btrim(contract_reference))>0)));
CREATE INDEX price_lists_contract_idx ON price_lists(company_id,customer_id,branch_id);

-- Derived from the immutable parent, never client-assigned applicability.
ALTER TABLE price_list_items
  ADD COLUMN contract_customer_id uuid,
  ADD COLUMN contract_branch_id uuid,
  ADD CONSTRAINT price_items_contract_customer_fk FOREIGN KEY(company_id,contract_customer_id)
    REFERENCES customers(company_id,id) ON DELETE RESTRICT,
  ADD CONSTRAINT price_items_contract_branch_fk FOREIGN KEY(company_id,contract_branch_id)
    REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  ADD CONSTRAINT price_items_contract_no_overlap EXCLUDE USING gist (
    company_id WITH =,contract_customer_id WITH =,
    (coalesce(contract_branch_id::text,'')) WITH =,sku_id WITH =,unit_id WITH =,
    tstzrange(effective_from,effective_to,'[)') WITH &&
  ) WHERE(active AND deleted_at IS NULL AND contract_customer_id IS NOT NULL);

CREATE FUNCTION pricing_contract_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent price_lists;
BEGIN
  SELECT * INTO STRICT parent FROM price_lists WHERE company_id=NEW.company_id AND id=NEW.price_list_id FOR SHARE;
  IF TG_OP='INSERT' THEN
    NEW.contract_customer_id:=parent.customer_id;
    NEW.contract_branch_id:=CASE WHEN parent.customer_id IS NOT NULL THEN parent.branch_id ELSE NULL END;
  ELSIF NEW.contract_customer_id IS DISTINCT FROM OLD.contract_customer_id OR
        NEW.contract_branch_id IS DISTINCT FROM OLD.contract_branch_id THEN
    RAISE EXCEPTION 'Contract applicability is immutable' USING ERRCODE='23514';
  END IF;
  IF NEW.contract_customer_id IS DISTINCT FROM parent.customer_id OR
     NEW.contract_branch_id IS DISTINCT FROM (CASE WHEN parent.customer_id IS NOT NULL THEN parent.branch_id ELSE NULL END) THEN
    RAISE EXCEPTION 'Contract applicability must match its parent' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' AND NEW.active AND NOT OLD.active AND parent.customer_id IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM approval_requests r
    WHERE r.company_id=NEW.company_id AND r.subject_type='master.price_list_item' AND r.subject_id=NEW.id
      AND r.action_code='master.price_list.activate_item' AND r.subject_version_no=OLD.version_no
      AND r.status IN ('PENDING','IN_REVIEW') AND r.payload_schema_version=2
      AND (r.proposed_payload_json->>'contract_customer_id')::uuid=parent.customer_id
      AND r.proposed_payload_json->>'contract_reference'=parent.contract_reference
      AND (r.proposed_payload_json->>'contract_branch_id')::uuid IS NOT DISTINCT FROM parent.branch_id
      AND (r.proposed_payload_json->>'price_list_version_no')::integer=parent.version_no
  ) THEN
    RAISE EXCEPTION 'Contract activation requires frozen customer applicability' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER price_items_contract_guard BEFORE INSERT OR UPDATE ON price_list_items
  FOR EACH ROW EXECUTE FUNCTION pricing_contract_guard();
