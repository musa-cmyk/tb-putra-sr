-- Forward-only F4 completion. No business seeds or historical receipt backfill.
CREATE TABLE sku_receipt_policies (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id), sku_id uuid NOT NULL,
  batch_required boolean NOT NULL, expiry_required boolean NOT NULL,
  effective_from timestamptz NOT NULL, effective_to timestamptz,
  active boolean NOT NULL DEFAULT true, version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid, deleted_at timestamptz,
  UNIQUE(company_id,id), CHECK(effective_to IS NULL OR effective_to>effective_from),
  FOREIGN KEY(company_id,sku_id) REFERENCES product_skus(company_id,id),
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id),
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id),
  CONSTRAINT sku_receipt_policy_effective_no_overlap EXCLUDE USING gist (
    company_id WITH =,sku_id WITH =,tstzrange(effective_from,effective_to,'[)') WITH &&
  ) WHERE (active AND deleted_at IS NULL)
);
CREATE INDEX sku_receipt_policies_effective_idx ON sku_receipt_policies(company_id,sku_id,effective_from);
CREATE TABLE goods_receipt_policy_evidence (
  id uuid PRIMARY KEY, company_id uuid NOT NULL, goods_receipt_item_id uuid NOT NULL,
  policy_id uuid NOT NULL, policy_version_no integer NOT NULL CHECK(policy_version_no>0),
  batch_required boolean NOT NULL, expiry_required boolean NOT NULL,
  effective_from timestamptz NOT NULL, effective_to timestamptz,
  evaluated_at timestamptz NOT NULL, created_by uuid NOT NULL,
  UNIQUE(company_id,goods_receipt_item_id),
  FOREIGN KEY(company_id,goods_receipt_item_id) REFERENCES goods_receipt_items(company_id,id),
  FOREIGN KEY(company_id,policy_id) REFERENCES sku_receipt_policies(company_id,id),
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id)
);
CREATE TRIGGER goods_receipt_policy_evidence_immutable BEFORE UPDATE OR DELETE ON goods_receipt_policy_evidence
  FOR EACH ROW EXECUTE FUNCTION f4_block_append_only();
CREATE FUNCTION f4_check_receipt_policy_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM sku_receipt_policies p JOIN goods_receipt_items l ON l.company_id=p.company_id AND l.sku_id=p.sku_id
    WHERE p.company_id=NEW.company_id AND p.id=NEW.policy_id AND l.id=NEW.goods_receipt_item_id
      AND p.version_no=NEW.policy_version_no AND p.batch_required=NEW.batch_required AND p.expiry_required=NEW.expiry_required
      AND p.effective_from=NEW.effective_from AND p.effective_to IS NOT DISTINCT FROM NEW.effective_to
      AND p.active AND p.deleted_at IS NULL AND p.effective_from<=NEW.evaluated_at AND (p.effective_to IS NULL OR p.effective_to>NEW.evaluated_at)) THEN
    RAISE EXCEPTION 'Receipt policy evidence differs from effective company/SKU policy' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER goods_receipt_policy_evidence_lineage BEFORE INSERT ON goods_receipt_policy_evidence
  FOR EACH ROW EXECUTE FUNCTION f4_check_receipt_policy_evidence();
CREATE FUNCTION f4_guard_receipt_policy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' AND (NEW.id,NEW.company_id,NEW.sku_id) IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.sku_id) THEN
    RAISE EXCEPTION 'Receipt policy identity is immutable' USING ERRCODE='23514';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('sku-receipt-policy:'||NEW.company_id||':'||NEW.sku_id,0));
  IF NEW.active AND NEW.deleted_at IS NULL AND EXISTS(
    SELECT 1 FROM sku_receipt_policies p WHERE p.company_id=NEW.company_id AND p.sku_id=NEW.sku_id AND p.id<>NEW.id
      AND p.active AND p.deleted_at IS NULL AND tstzrange(p.effective_from,p.effective_to,'[)') && tstzrange(NEW.effective_from,NEW.effective_to,'[)')) THEN
    RAISE EXCEPTION 'Overlapping receipt policy effective periods' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER sku_receipt_policy_guard BEFORE INSERT OR UPDATE ON sku_receipt_policies FOR EACH ROW EXECUTE FUNCTION f4_guard_receipt_policy();
CREATE FUNCTION f4_guard_line_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW)->'id',to_jsonb(NEW)->'company_id') IS DISTINCT FROM (to_jsonb(OLD)->'id',to_jsonb(OLD)->'company_id')
    OR (to_jsonb(NEW)->TG_ARGV[0]) IS DISTINCT FROM (to_jsonb(OLD)->TG_ARGV[0]) THEN
    RAISE EXCEPTION 'F4 line identity and parent lineage are immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER purchase_order_items_identity BEFORE UPDATE ON purchase_order_items FOR EACH ROW EXECUTE FUNCTION f4_guard_line_identity('purchase_order_id');
CREATE TRIGGER goods_receipt_items_identity BEFORE UPDATE ON goods_receipt_items FOR EACH ROW EXECUTE FUNCTION f4_guard_line_identity('goods_receipt_id');
CREATE TRIGGER goods_receipt_reversal_items_identity BEFORE UPDATE ON goods_receipt_reversal_items FOR EACH ROW EXECUTE FUNCTION f4_guard_line_identity('reversal_id');
CREATE TRIGGER supplier_contacts_identity BEFORE UPDATE ON supplier_contacts FOR EACH ROW EXECUTE FUNCTION f4_guard_line_identity('supplier_id');
CREATE FUNCTION f4_guard_quarantine_owner() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE receipt record; location record;
BEGIN
  SELECT * INTO receipt FROM goods_receipts WHERE company_id=NEW.company_id AND id=NEW.goods_receipt_id;
  SELECT * INTO location FROM stock_locations WHERE company_id=NEW.company_id AND id=NEW.stock_location_id;
  IF NEW.condition='DAMAGED' AND location.warehouse_id IS NOT NULL AND location.warehouse_id IS DISTINCT FROM receipt.warehouse_id THEN
    RAISE EXCEPTION 'Quarantine warehouse differs from receipt warehouse' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER goods_receipt_quarantine_owner BEFORE INSERT OR UPDATE ON goods_receipt_items FOR EACH ROW EXECUTE FUNCTION f4_guard_quarantine_owner();
-- Invoice/evidence lines already reject every update/delete, including reparenting.
-- UPDATE/DELETE authorize the OLD parent. INSERT authorizes NEW. The identity
-- guards above independently forbid moving any line between parent documents.
CREATE OR REPLACE FUNCTION f4_guard_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_status text; parent_id uuid; tenant uuid;
BEGIN
  IF TG_OP='INSERT' THEN parent_id:=NEW.purchase_order_id;tenant:=NEW.company_id;
  ELSE parent_id:=OLD.purchase_order_id;tenant:=OLD.company_id; END IF;
  SELECT status INTO parent_status FROM purchase_orders WHERE company_id=tenant AND id=parent_id FOR UPDATE;
  IF parent_status IS NULL OR (parent_status NOT IN ('DRAFT','RETURNED') AND
    (TG_OP<>'UPDATE' OR (to_jsonb(NEW)-'received_qty_base_cache') IS DISTINCT FROM (to_jsonb(OLD)-'received_qty_base_cache'))) THEN
    RAISE EXCEPTION 'PO lines are immutable outside revision' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END; $$;
CREATE OR REPLACE FUNCTION f4_guard_receipt_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_status text; origin jsonb; tenant uuid;
BEGIN
  IF TG_OP='INSERT' THEN origin:=to_jsonb(NEW); ELSE origin:=to_jsonb(OLD); END IF;
  tenant:=(origin->>'company_id')::uuid;
  IF TG_TABLE_NAME='goods_receipt_items' THEN
    SELECT status INTO parent_status FROM goods_receipts WHERE company_id=tenant AND id=(origin->>'goods_receipt_id')::uuid FOR UPDATE;
  ELSE
    SELECT status INTO parent_status FROM goods_receipt_reversals WHERE company_id=tenant AND id=(origin->>'reversal_id')::uuid FOR UPDATE;
  END IF;
  IF parent_status IS DISTINCT FROM 'DRAFT' THEN RAISE EXCEPTION 'Receipt proposal lines are immutable' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END; $$;
CREATE FUNCTION f4_guard_invoice_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Supplier invoice commercial evidence is immutable' USING ERRCODE='23514'; END; $$;
CREATE TRIGGER supplier_invoice_history BEFORE UPDATE OR DELETE ON supplier_invoices FOR EACH ROW EXECUTE FUNCTION f4_guard_invoice_history();
-- Configuration may change before first use. Allocated sequence identity/format cannot be rewritten.
CREATE FUNCTION f4_guard_used_sequence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id,NEW.company_id) IS DISTINCT FROM (OLD.id,OLD.company_id) OR
    (EXISTS(SELECT 1 FROM document_number_allocations WHERE company_id=OLD.company_id AND sequence_id=OLD.id) AND
     (NEW.branch_id,NEW.document_type,NEW.prefix_template,NEW.period_pattern,NEW.reset_policy) IS DISTINCT FROM
     (OLD.branch_id,OLD.document_type,OLD.prefix_template,OLD.period_pattern,OLD.reset_policy)) THEN
    RAISE EXCEPTION 'Allocated sequence identity/format is immutable; configure a successor' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER document_sequences_used_guard BEFORE UPDATE ON document_sequences FOR EACH ROW EXECUTE FUNCTION f4_guard_used_sequence();
INSERT INTO permissions(id,code,module,action,description,sensitive,created_by,updated_by)
SELECT ('10000000-0000-4000-8000-'||lpad((200+ordinality)::text,12,'0'))::uuid,
  'master.sku_receipt_policy.'||action,'master.sku_receipt_policy',action,'F4 explicit SKU receipt policy',action<>'read',NULL,NULL
FROM unnest(ARRAY['read','create','update','deactivate']) WITH ORDINALITY AS actions(action,ordinality);
