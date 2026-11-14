-- BR-02.03/04/05: forward-only, no business defaults or historical backfill.
ALTER TABLE price_list_items
  ADD COLUMN supersedes_price_item_id uuid,
  ADD COLUMN supersedes_price_item_version_no integer,
  ADD CONSTRAINT price_item_predecessor_fk FOREIGN KEY(company_id,supersedes_price_item_id)
    REFERENCES price_list_items(company_id,id) ON DELETE RESTRICT,
  ADD CONSTRAINT price_item_predecessor_pair CHECK(
    (supersedes_price_item_id IS NULL)=(supersedes_price_item_version_no IS NULL) AND
    (supersedes_price_item_id IS NULL OR (supersedes_price_item_id<>id AND supersedes_price_item_version_no>0)));
CREATE UNIQUE INDEX price_item_one_active_successor ON price_list_items(company_id,supersedes_price_item_id)
  WHERE active AND supersedes_price_item_id IS NOT NULL;
CREATE OR REPLACE FUNCTION pricing_lineage_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
      IF (to_jsonb(NEW)-ARRAY['effective_to','version_no','updated_at','updated_by']) IS DISTINCT FROM
         (to_jsonb(OLD)-ARRAY['effective_to','version_no','updated_at','updated_by']) OR
         NEW.effective_to IS NULL OR NEW.effective_to<=OLD.effective_from OR NEW.effective_to<clock_timestamp() OR
         (OLD.effective_to IS NOT NULL AND NEW.effective_to>=OLD.effective_to) OR NOT EXISTS (
        SELECT 1 FROM price_list_items successor JOIN approval_requests r
          ON r.company_id=successor.company_id AND r.subject_id=successor.id
        JOIN approval_actions a ON a.company_id=r.company_id AND a.approval_request_id=r.id
        WHERE successor.company_id=OLD.company_id AND successor.supersedes_price_item_id=OLD.id
          AND successor.supersedes_price_item_version_no=OLD.version_no AND NOT successor.active
          AND successor.price_list_id=OLD.price_list_id AND successor.sku_id=OLD.sku_id AND successor.unit_id=OLD.unit_id
          AND successor.effective_from=NEW.effective_to AND r.subject_type='master.price_list_item'
          AND r.action_code='master.price_list.activate_item' AND r.subject_version_no=successor.version_no
          AND r.status IN ('PENDING','IN_REVIEW') AND (r.expires_at IS NULL OR r.expires_at>clock_timestamp())
          AND (r.proposed_payload_json->>'supersedes_price_item_id')::uuid=OLD.id
          AND (r.proposed_payload_json->>'supersedes_price_item_version_no')::integer=OLD.version_no
          AND (r.proposed_payload_json->>'effective_from')::timestamptz=NEW.effective_to
          AND a.action='APPROVE' AND a.actor_id<>r.requested_by AND a.actor_id=NEW.updated_by
          AND a.step_no=(SELECT max((s->>'step_no')::integer) FROM jsonb_array_elements(r.policy_snapshot_json->'steps') s)
          AND (SELECT count(*) FROM approval_actions ac WHERE ac.company_id=r.company_id AND ac.approval_request_id=r.id AND ac.step_no=a.step_no AND ac.action='APPROVE') >=
            (SELECT (s->>'min_approvals')::integer FROM jsonb_array_elements(r.policy_snapshot_json->'steps') s WHERE (s->>'step_no')::integer=a.step_no)
      ) THEN
        RAISE EXCEPTION 'Approved price versions require atomic approved supersession' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END IF;
    IF TG_OP='UPDATE' AND (NEW.supersedes_price_item_id IS DISTINCT FROM OLD.supersedes_price_item_id OR
      NEW.supersedes_price_item_version_no IS DISTINCT FROM OLD.supersedes_price_item_version_no) THEN
      RAISE EXCEPTION 'Pricing predecessor lineage is immutable' USING ERRCODE='23514';
    END IF;
    IF TG_OP='UPDATE' AND NEW.active AND NOT OLD.active AND NEW.supersedes_price_item_id IS NOT NULL AND NOT EXISTS(
      SELECT 1 FROM price_list_items prior WHERE prior.company_id=NEW.company_id AND prior.id=NEW.supersedes_price_item_id
        AND prior.active AND prior.price_list_id=NEW.price_list_id AND prior.sku_id=NEW.sku_id AND prior.unit_id=NEW.unit_id
        AND prior.effective_to=NEW.effective_from AND prior.version_no=NEW.supersedes_price_item_version_no+1
    ) THEN
      RAISE EXCEPTION 'Pricing successor must match its atomically end-dated predecessor' USING ERRCODE='23514';
    END IF;
    -- Activation requires the final independent F0-B action in this transaction.
    IF NEW.active AND (TG_OP='INSERT' OR NOT EXISTS (
      SELECT 1 FROM approval_requests r JOIN approval_actions a ON a.company_id=r.company_id AND a.approval_request_id=r.id
      WHERE r.company_id=NEW.company_id AND r.subject_type='master.price_list_item' AND r.subject_id=NEW.id
        AND r.action_code='master.price_list.activate_item' AND r.subject_version_no=OLD.version_no
        AND r.status IN ('PENDING','IN_REVIEW') AND (r.expires_at IS NULL OR r.expires_at>clock_timestamp())
        AND a.action='APPROVE' AND a.actor_id<>r.requested_by AND a.actor_id=NEW.updated_by
        AND a.step_no=(SELECT max((s->>'step_no')::integer) FROM jsonb_array_elements(r.policy_snapshot_json->'steps') s)
        AND (SELECT count(*) FROM approval_actions ac WHERE ac.company_id=r.company_id AND ac.approval_request_id=r.id AND ac.step_no=a.step_no AND ac.action='APPROVE') >=
          (SELECT (s->>'min_approvals')::integer FROM jsonb_array_elements(r.policy_snapshot_json->'steps') s WHERE (s->>'step_no')::integer=a.step_no)
        AND (r.proposed_payload_json->>'supersedes_price_item_id')::uuid IS NOT DISTINCT FROM NEW.supersedes_price_item_id
        AND (r.proposed_payload_json->>'supersedes_price_item_version_no')::integer IS NOT DISTINCT FROM NEW.supersedes_price_item_version_no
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

-- A predecessor end-date may never commit without its approved successor.
CREATE FUNCTION pricing_supersession_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.active AND NEW.effective_to IS DISTINCT FROM OLD.effective_to AND NOT EXISTS(
    SELECT 1 FROM price_list_items i JOIN approval_requests r ON r.company_id=i.company_id AND r.subject_id=i.id
    WHERE i.company_id=NEW.company_id AND i.supersedes_price_item_id=NEW.id AND i.active
      AND i.supersedes_price_item_version_no=OLD.version_no AND i.effective_from=NEW.effective_to
      AND i.price_list_id=NEW.price_list_id AND i.sku_id=NEW.sku_id AND i.unit_id=NEW.unit_id
      AND r.subject_type='master.price_list_item' AND r.action_code='master.price_list.activate_item' AND r.status='APPROVED'
      AND (r.proposed_payload_json->>'supersedes_price_item_id')::uuid=NEW.id
      AND (r.proposed_payload_json->>'supersedes_price_item_version_no')::integer=OLD.version_no
  ) THEN
    RAISE EXCEPTION 'Pricing supersession must activate atomically' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER price_items_supersession_commit_guard AFTER UPDATE ON price_list_items
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pricing_supersession_commit_guard();
