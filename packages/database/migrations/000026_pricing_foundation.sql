-- PRD-ADM-002/004, BR-02.03/05, BR-03.02, AC-GEN-003/008/017.
-- Canonical structure only: no price, role, assignment or approval-policy seeds.
CREATE TABLE price_lists (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code varchar(48) NOT NULL CHECK(code=upper(btrim(code)) AND length(code)>0),
  name varchar(120) NOT NULL CHECK(length(btrim(name))>0),
  customer_type_id uuid, branch_id uuid,
  effective_from timestamptz NOT NULL, effective_to timestamptz,
  priority integer NOT NULL DEFAULT 100,
  active boolean NOT NULL DEFAULT true, version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid, deleted_at timestamptz,
  UNIQUE(company_id,id),
  CHECK(effective_to IS NULL OR effective_to>effective_from),
  FOREIGN KEY(company_id,customer_type_id) REFERENCES customer_types(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT price_lists_effective_no_overlap EXCLUDE USING gist (
    company_id WITH =,code WITH =,
    (COALESCE(customer_type_id,'00000000-0000-0000-0000-000000000000'::uuid)) WITH =,
    (COALESCE(branch_id,'00000000-0000-0000-0000-000000000000'::uuid)) WITH =,
    tstzrange(effective_from,effective_to,'[)') WITH &&
  ) WHERE(active AND deleted_at IS NULL)
);
CREATE INDEX price_lists_scope_idx ON price_lists(company_id,customer_type_id,branch_id,effective_to);
CREATE TABLE price_list_items (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  price_list_id uuid NOT NULL, sku_id uuid NOT NULL, unit_id uuid NOT NULL,
  selling_price numeric(19,2) NOT NULL CHECK(selling_price>=0),
  minimum_price numeric(19,2) NOT NULL CHECK(minimum_price>=0),
  effective_from timestamptz NOT NULL, effective_to timestamptz,
  active boolean NOT NULL DEFAULT true, version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid, deleted_at timestamptz,
  UNIQUE(company_id,id), CHECK(effective_to IS NULL OR effective_to>effective_from),
  FOREIGN KEY(company_id,price_list_id) REFERENCES price_lists(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sku_id) REFERENCES product_skus(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,unit_id) REFERENCES units(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT price_items_effective_no_overlap EXCLUDE USING gist (
    company_id WITH =,price_list_id WITH =,sku_id WITH =,unit_id WITH =,
    tstzrange(effective_from,effective_to,'[)') WITH &&
  ) WHERE(active AND deleted_at IS NULL)
);
CREATE INDEX price_items_sku_unit_idx ON price_list_items(company_id,sku_id,unit_id,effective_to);
CREATE FUNCTION pricing_lineage_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'Pricing history cannot be deleted' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' AND (
    NEW.id IS DISTINCT FROM OLD.id OR NEW.company_id IS DISTINCT FROM OLD.company_id OR
    NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by OR
    NEW.version_no<>OLD.version_no+1) THEN
    RAISE EXCEPTION 'Pricing lineage and version are protected' USING ERRCODE='23514';
  END IF;
  IF TG_TABLE_NAME='price_list_items' THEN
    IF TG_OP='UPDATE' AND OLD.active THEN
      RAISE EXCEPTION 'Approved price versions are immutable' USING ERRCODE='23514';
    END IF;
    -- Activation requires the final independent F0-B action in this transaction.
    IF NEW.active AND (TG_OP='INSERT' OR NOT EXISTS (
      SELECT 1 FROM approval_requests r JOIN approval_actions a ON a.company_id=r.company_id AND a.approval_request_id=r.id
      WHERE r.company_id=NEW.company_id AND r.subject_type='master.price_list_item' AND r.subject_id=NEW.id
        AND r.action_code='master.price_list.activate_item' AND r.subject_version_no=OLD.version_no
        AND r.status IN ('PENDING','IN_REVIEW') AND (r.expires_at IS NULL OR r.expires_at>now())
        AND a.action='APPROVE' AND a.actor_id<>r.requested_by AND a.actor_id=NEW.updated_by
        AND a.step_no=(SELECT max((s->>'step_no')::integer) FROM jsonb_array_elements(r.policy_snapshot_json->'steps') s)
        AND (SELECT count(*) FROM approval_actions ac WHERE ac.company_id=r.company_id AND ac.approval_request_id=r.id AND ac.step_no=a.step_no AND ac.action='APPROVE') >=
          (SELECT (s->>'min_approvals')::integer FROM jsonb_array_elements(r.policy_snapshot_json->'steps') s WHERE (s->>'step_no')::integer=a.step_no)
        AND (r.proposed_payload_json->>'selling_price')::numeric=NEW.selling_price
        AND (r.proposed_payload_json->>'minimum_price')::numeric=NEW.minimum_price
        AND (r.proposed_payload_json->>'price_list_id')::uuid=NEW.price_list_id
        AND (r.proposed_payload_json->>'sku_id')::uuid=NEW.sku_id
        AND (r.proposed_payload_json->>'unit_id')::uuid=NEW.unit_id
        AND (r.proposed_payload_json->>'effective_from')::timestamptz=NEW.effective_from
        AND (r.proposed_payload_json->>'effective_to')::timestamptz IS NOT DISTINCT FROM NEW.effective_to
    )) THEN
      RAISE EXCEPTION 'An independent final pricing approval is required' USING ERRCODE='23514';
    END IF;
    IF TG_OP='UPDATE' AND (NEW.price_list_id IS DISTINCT FROM OLD.price_list_id OR
      NEW.sku_id IS DISTINCT FROM OLD.sku_id OR NEW.unit_id IS DISTINCT FROM OLD.unit_id) THEN
      RAISE EXCEPTION 'Pricing item lineage is immutable' USING ERRCODE='23514';
    END IF;
    IF NOT NEW.active AND EXISTS(SELECT 1 FROM approval_requests r WHERE r.company_id=NEW.company_id
      AND r.subject_type='master.price_list_item' AND r.subject_id=NEW.id AND r.status IN ('PENDING','IN_REVIEW')) THEN
      RAISE EXCEPTION 'Pending price proposals cannot be edited' USING ERRCODE='23514';
    END IF;
  ELSIF EXISTS(SELECT 1 FROM price_list_items i WHERE i.company_id=OLD.company_id AND i.price_list_id=OLD.id) THEN
    RAISE EXCEPTION 'A populated list preserves scoped pricing history' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER price_lists_history_guard BEFORE UPDATE OR DELETE ON price_lists
  FOR EACH ROW EXECUTE FUNCTION pricing_lineage_guard();
CREATE TRIGGER price_items_history_guard BEFORE INSERT OR UPDATE OR DELETE ON price_list_items
  FOR EACH ROW EXECUTE FUNCTION pricing_lineage_guard();
INSERT INTO permissions(id,code,module,action,description,sensitive)
SELECT gen_random_uuid(),'master.price_list.'||action,'master.price_list',action,'Pricing master '||action,true
FROM (VALUES('read'),('create'),('update'),('deactivate')) AS commands(action)
ON CONFLICT(code) DO NOTHING;
