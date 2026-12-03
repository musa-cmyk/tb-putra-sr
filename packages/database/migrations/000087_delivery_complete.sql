-- DLV-09 bukti terima (Lock API DLV-09/CMD-10 "Complete delivery"; Owner decision 2026-11-26
-- DLV-01: proof of delivery = recipient name + server time + 1 photo; DLV-03 partial allowed;
-- COST-01: cost of goods = weighted-average cost recorded in the stock ledger when stock is issued).
-- The driver/warehouse uploads one photo, then completes attempt 1 with the recipient name and the
-- delivered quantity per line. In one transaction: proof_of_delivery (received_at = server time),
-- delivered quantities, the attempt outcome, and a SALE_ISSUE posting from the company IN_TRANSIT
-- location for the delivered quantities (this is when stock leaves to the customer and its cost
-- is recorded). Undelivered quantity stays in transit for return-to-warehouse (later slice).
-- Additive (NEXT-02): one catalog permission, witness tables, re-created guards that only add
-- transitions.

INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000937','delivery.complete','delivery','complete','Selesaikan surat jalan dengan bukti terima',false)
ON CONFLICT(code) DO NOTHING;

-- One POD photo upload binds an immutable attachment to its delivery order (while on the road).
CREATE TABLE delivery_pod_photos (
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  attachment_id uuid NOT NULL,
  delivery_order_id uuid NOT NULL,
  uploaded_by uuid NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY(company_id,attachment_id),
  FOREIGN KEY(company_id,attachment_id) REFERENCES attachments(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,delivery_order_id) REFERENCES delivery_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,uploaded_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX delivery_pod_photos_order_idx ON delivery_pod_photos(company_id,delivery_order_id);
CREATE FUNCTION guard_delivery_pod_photo() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'delivery photo history is preserved' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM delivery_orders d WHERE d.company_id=NEW.company_id AND d.id=NEW.delivery_order_id
      AND d.status='OUT_FOR_DELIVERY')
    OR NOT EXISTS(SELECT 1 FROM attachments a JOIN attachment_contents c ON c.company_id=a.company_id AND c.attachment_id=a.id
      WHERE a.company_id=NEW.company_id AND a.id=NEW.attachment_id AND a.classification='DELIVERY_POD_PHOTO'
        AND a.deleted_at IS NULL AND a.mime_type IN('image/jpeg','image/png','image/webp'))
  THEN RAISE EXCEPTION 'POD photo must be a stored image of a delivery on the road' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER delivery_pod_photos_guard BEFORE INSERT OR UPDATE OR DELETE ON delivery_pod_photos
  FOR EACH ROW EXECUTE FUNCTION guard_delivery_pod_photo();
CREATE TRIGGER delivery_pod_photos_no_truncate BEFORE TRUNCATE ON delivery_pod_photos
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- Completion witness (one per delivery order) and its lines.
CREATE TABLE delivery_order_completions (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  delivery_order_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  proof_of_delivery_id uuid NOT NULL,
  inventory_posting_id uuid,
  result_status varchar(24) NOT NULL CHECK(result_status IN('DELIVERED','PARTIAL_DELIVERED')),
  order_version_before integer NOT NULL CHECK(order_version_before>0),
  order_version_after integer NOT NULL CHECK(order_version_after=order_version_before+1),
  actor_id uuid NOT NULL,
  completed_at timestamptz NOT NULL,
  completion_txid bigint NOT NULL DEFAULT txid_current(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,id), UNIQUE(company_id,delivery_order_id), UNIQUE(company_id,attempt_id),
  FOREIGN KEY(company_id,delivery_order_id) REFERENCES delivery_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,attempt_id) REFERENCES delivery_attempts(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,inventory_posting_id) REFERENCES inventory_postings(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,actor_id) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE TABLE delivery_order_completion_items (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  delivery_order_completion_id uuid NOT NULL,
  delivery_order_item_id uuid NOT NULL,
  delivered_qty_base numeric(19,4) NOT NULL CHECK(delivered_qty_base>=0),
  issue_ledger_id uuid,
  completion_txid bigint NOT NULL DEFAULT txid_current(),
  UNIQUE(company_id,id), UNIQUE(company_id,delivery_order_item_id),
  CHECK((delivered_qty_base=0)=(issue_ledger_id IS NULL)),
  FOREIGN KEY(company_id,delivery_order_completion_id) REFERENCES delivery_order_completions(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,delivery_order_item_id) REFERENCES delivery_order_items(company_id,id) ON DELETE RESTRICT
);
CREATE TRIGGER delivery_order_completions_immutable BEFORE UPDATE OR DELETE ON delivery_order_completions
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER delivery_order_completions_no_truncate BEFORE TRUNCATE ON delivery_order_completions
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER delivery_order_completion_items_immutable BEFORE UPDATE OR DELETE ON delivery_order_completion_items
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER delivery_order_completion_items_no_truncate BEFORE TRUNCATE ON delivery_order_completion_items
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- POD: born with its same-transaction completion; photo bound to this delivery; server time.
CREATE FUNCTION guard_proof_of_delivery_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE k delivery_order_completions%ROWTYPE; t delivery_attempts%ROWTYPE;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'proof of delivery is immutable' USING ERRCODE='23514'; END IF;
  SELECT * INTO k FROM delivery_order_completions WHERE company_id=NEW.company_id AND proof_of_delivery_id=NEW.id;
  SELECT * INTO t FROM delivery_attempts WHERE company_id=NEW.company_id AND id=NEW.delivery_attempt_id;
  IF k.id IS NULL OR k.completion_txid<>txid_current() OR k.attempt_id<>NEW.delivery_attempt_id
    OR NEW.received_at<>k.completed_at OR NEW.created_by IS DISTINCT FROM k.actor_id
    OR length(btrim(NEW.recipient_name))=0 OR NEW.photo_attachment_id IS NULL
    OR NOT EXISTS(SELECT 1 FROM delivery_pod_photos p WHERE p.company_id=NEW.company_id
      AND p.attachment_id=NEW.photo_attachment_id AND p.delivery_order_id=t.delivery_order_id)
  THEN RAISE EXCEPTION 'Proof of delivery requires its completion, recipient and a photo of this delivery' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER proof_of_delivery_writer_guard BEFORE INSERT OR UPDATE OR DELETE ON proof_of_delivery
  FOR EACH ROW EXECUTE FUNCTION guard_proof_of_delivery_write();
CREATE TRIGGER proof_of_delivery_no_truncate BEFORE TRUNCATE ON proof_of_delivery
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- Commit check: every dispatched line is answered, quantities match, and the delivered quantity
-- left IN_TRANSIT as SALE_ISSUE in this completion's posting.
CREATE FUNCTION check_delivery_order_completed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d delivery_orders%ROWTYPE; delivered numeric;
BEGIN
  SELECT * INTO d FROM delivery_orders WHERE company_id=NEW.company_id AND id=NEW.delivery_order_id;
  SELECT coalesce(sum(delivered_qty_base),0) INTO delivered FROM delivery_order_completion_items
    WHERE company_id=NEW.company_id AND delivery_order_completion_id=NEW.id;
  IF d.status<>NEW.result_status
    OR NOT EXISTS(SELECT 1 FROM proof_of_delivery p WHERE p.company_id=NEW.company_id AND p.id=NEW.proof_of_delivery_id)
    OR NOT EXISTS(SELECT 1 FROM delivery_attempts t WHERE t.company_id=NEW.company_id AND t.id=NEW.attempt_id
      AND t.delivery_order_id=NEW.delivery_order_id AND t.outcome=NEW.result_status)
    OR delivered<=0 OR (NEW.inventory_posting_id IS NULL)
    OR NOT EXISTS(SELECT 1 FROM inventory_postings p WHERE p.company_id=NEW.company_id AND p.id=NEW.inventory_posting_id
      AND p.posting_type='SALE_ISSUE' AND p.reference_type='DELIVERY_COMPLETION' AND p.reference_id=NEW.id)
    OR EXISTS(SELECT 1 FROM delivery_order_items l WHERE l.company_id=NEW.company_id AND l.delivery_order_id=NEW.delivery_order_id
      AND NOT EXISTS(SELECT 1 FROM delivery_order_completion_items i WHERE i.company_id=l.company_id
        AND i.delivery_order_completion_id=NEW.id AND i.delivery_order_item_id=l.id AND i.delivered_qty_base=l.delivered_qty_base))
    OR (NEW.result_status='DELIVERED') <> NOT EXISTS(SELECT 1 FROM delivery_order_items l WHERE l.company_id=NEW.company_id
      AND l.delivery_order_id=NEW.delivery_order_id AND l.delivered_qty_base<l.dispatched_qty_base)
    OR EXISTS(SELECT 1 FROM delivery_order_completion_items i
      LEFT JOIN inventory_ledger g ON g.company_id=i.company_id AND g.id=i.issue_ledger_id
      LEFT JOIN stock_locations s ON s.company_id=g.company_id AND s.id=g.stock_location_id
      WHERE i.company_id=NEW.company_id AND i.delivery_order_completion_id=NEW.id AND i.delivered_qty_base>0
        AND (g.id IS NULL OR g.inventory_posting_id<>NEW.inventory_posting_id OR g.movement_type<>'SALE_ISSUE'
          OR g.qty_delta_base<>-i.delivered_qty_base OR s.location_type<>'IN_TRANSIT'))
  THEN RAISE EXCEPTION 'Delivery completion is incomplete or does not match its stock issue' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER delivery_order_completions_complete AFTER INSERT ON delivery_order_completions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_delivery_order_completed();

-- Re-created from 000086, each adding only the completion transition.
CREATE OR REPLACE FUNCTION guard_delivery_order_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c delivery_order_cancellations%ROWTYPE; r delivery_order_ready_marks%ROWTYPE;
  k delivery_order_completions%ROWTYPE;
  w delivery_order_dispatches%ROWTYPE;
  fixed text[] := ARRAY['status','version_no','updated_at','updated_by'];
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'delivery history is preserved' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'WAITING' OR NEW.version_no<>1 OR NEW.posted_at IS NOT NULL OR NEW.posted_by IS NOT NULL
      OR NEW.cancelled_at IS NOT NULL OR NEW.cancelled_by IS NOT NULL OR NEW.cancel_reason_code_id IS NOT NULL
      OR NEW.cod_amount<>0 OR NEW.delivery_fee<0 OR NEW.updated_by IS DISTINCT FROM NEW.created_by
    THEN RAISE EXCEPTION 'A delivery order starts WAITING without dispatch, cancellation or COD' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status='WAITING' AND NEW.status='CANCELLED' THEN
    SELECT * INTO c FROM delivery_order_cancellations WHERE company_id=NEW.company_id AND delivery_order_id=NEW.id;
    IF c.id IS NULL OR c.cancellation_txid<>txid_current()
      OR c.order_version_before<>OLD.version_no OR c.order_version_after<>NEW.version_no
      OR NEW.cancelled_by IS DISTINCT FROM c.actor_id OR NEW.updated_by IS DISTINCT FROM c.actor_id
      OR NEW.cancelled_at IS DISTINCT FROM c.cancelled_at OR NEW.cancel_reason_code_id IS DISTINCT FROM c.reason_code_id
      OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by','cancelled_at','cancelled_by','cancel_reason_code_id'])
         IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by','cancelled_at','cancelled_by','cancel_reason_code_id'])
    THEN RAISE EXCEPTION 'Delivery cancellation requires its same-transaction witness and unchanged fields' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN('WAITING','PREPARING') AND NEW.status='READY' THEN
    SELECT * INTO r FROM delivery_order_ready_marks WHERE company_id=NEW.company_id AND delivery_order_id=NEW.id
      AND order_version_before=OLD.version_no;
    IF r.id IS NULL OR r.ready_txid<>txid_current() OR r.order_version_after<>NEW.version_no
      OR NEW.updated_by IS DISTINCT FROM r.actor_id
      OR (to_jsonb(NEW)-fixed) IS DISTINCT FROM (to_jsonb(OLD)-fixed)
    THEN RAISE EXCEPTION 'Delivery READY requires its same-transaction witness and unchanged fields' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status='READY' AND NEW.status='OUT_FOR_DELIVERY' THEN
    SELECT * INTO w FROM delivery_order_dispatches WHERE company_id=NEW.company_id AND delivery_order_id=NEW.id;
    IF w.id IS NULL OR w.dispatch_txid<>txid_current()
      OR w.order_version_before<>OLD.version_no OR w.order_version_after<>NEW.version_no
      OR NEW.updated_by IS DISTINCT FROM w.actor_id
      OR (to_jsonb(NEW)-fixed) IS DISTINCT FROM (to_jsonb(OLD)-fixed)
    THEN RAISE EXCEPTION 'Delivery dispatch requires its same-transaction witness and unchanged fields' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status='OUT_FOR_DELIVERY' AND NEW.status IN('DELIVERED','PARTIAL_DELIVERED') THEN
    SELECT * INTO k FROM delivery_order_completions WHERE company_id=NEW.company_id AND delivery_order_id=NEW.id;
    IF k.id IS NULL OR k.completion_txid<>txid_current() OR k.result_status<>NEW.status
      OR k.order_version_before<>OLD.version_no OR k.order_version_after<>NEW.version_no
      OR NEW.updated_by IS DISTINCT FROM k.actor_id
      OR (to_jsonb(NEW)-fixed) IS DISTINCT FROM (to_jsonb(OLD)-fixed)
    THEN RAISE EXCEPTION 'Delivery completion requires its same-transaction witness and unchanged fields' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'delivery writer is unavailable for this transition' USING ERRCODE='23514';
END $$;

CREATE OR REPLACE FUNCTION guard_delivery_order_item_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'delivery lines are changed only by later delivery commands' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' AND OLD.dispatched_qty_base<>0 THEN
    IF OLD.delivered_qty_base<>0 OR NEW.delivered_qty_base<0 OR NEW.delivered_qty_base>OLD.dispatched_qty_base
      OR (to_jsonb(NEW)-'delivered_qty_base') IS DISTINCT FROM (to_jsonb(OLD)-'delivered_qty_base')
      OR NOT EXISTS(SELECT 1 FROM delivery_order_completion_items i WHERE i.company_id=NEW.company_id
        AND i.delivery_order_item_id=NEW.id AND i.completion_txid=txid_current() AND i.delivered_qty_base=NEW.delivered_qty_base)
    THEN RAISE EXCEPTION 'delivery lines are changed only by later delivery commands' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.dispatched_qty_base<>0 OR NEW.dispatched_qty_base<>OLD.planned_qty_base
      OR (to_jsonb(NEW)-'dispatched_qty_base') IS DISTINCT FROM (to_jsonb(OLD)-'dispatched_qty_base')
      OR NOT EXISTS(SELECT 1 FROM delivery_order_dispatch_items i WHERE i.company_id=NEW.company_id
        AND i.delivery_order_item_id=NEW.id AND i.dispatch_txid=txid_current() AND i.quantity_base=NEW.dispatched_qty_base)
    THEN RAISE EXCEPTION 'delivery lines are changed only by later delivery commands' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.planned_qty_base<=0 OR NEW.dispatched_qty_base<>0 OR NEW.delivered_qty_base<>0 OR NEW.returned_qty_base<>0
    OR NOT EXISTS(SELECT 1 FROM delivery_order_creations w JOIN delivery_orders d
      ON d.company_id=w.company_id AND d.id=w.delivery_order_id
      WHERE w.company_id=NEW.company_id AND w.delivery_order_id=NEW.delivery_order_id
        AND w.creation_txid=txid_current() AND d.status='WAITING' AND d.version_no=1)
  THEN RAISE EXCEPTION 'Delivery line requires its WAITING order created in this transaction' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION guard_delivery_attempt_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'delivery attempts change only through later delivery commands' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.outcome<>'IN_PROGRESS' OR NEW.outcome NOT IN('DELIVERED','PARTIAL_DELIVERED')
      OR (to_jsonb(NEW)-ARRAY['outcome','completed_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['outcome','completed_at'])
      OR NOT EXISTS(SELECT 1 FROM delivery_order_completions k WHERE k.company_id=NEW.company_id
        AND k.attempt_id=NEW.id AND k.completion_txid=txid_current() AND k.result_status=NEW.outcome
        AND k.completed_at=NEW.completed_at)
    THEN RAISE EXCEPTION 'delivery attempts change only through later delivery commands' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.attempt_no<>1 OR NEW.outcome<>'IN_PROGRESS' OR NEW.dispatch_at IS NULL
    OR NEW.arrived_at IS NOT NULL OR NEW.completed_at IS NOT NULL OR NEW.failure_reason_code_id IS NOT NULL
    OR NEW.return_received_at IS NOT NULL
    OR NOT EXISTS(SELECT 1 FROM delivery_order_dispatches w WHERE w.company_id=NEW.company_id
      AND w.delivery_order_id=NEW.delivery_order_id AND w.attempt_id=NEW.id AND w.dispatch_txid=txid_current()
      AND w.dispatched_at=NEW.dispatch_at)
  THEN RAISE EXCEPTION 'Delivery attempt requires its same-transaction dispatch' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
