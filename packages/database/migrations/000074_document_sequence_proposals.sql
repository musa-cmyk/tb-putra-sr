-- SETUP-01 (Owner decision 2026-11-19, DEMO-B3b): an administrator proposes numbering for cash
-- sessions, purchase orders, goods receipts and their reversals through the same maker-checker
-- path as payment receipts (POST /api/v1/document-sequences/creation-requests). The guards that
-- 000062 applies to PAYMENT_RECEIPT rows now cover these document types too:
--   * an approved row must match its APPROVED request, including the proposed document type
--     (a payload without document_type means PAYMENT_RECEIPT, so existing receipts are unchanged);
--   * identity and format of an approved row cannot change without a new approved proposal;
--   * approved history cannot be deleted.
-- Rows written before this migration without an approval (for example the local UAT setup or the
-- demo seed) keep their current behaviour. Additive only: no data change, GRANT or seed.
CREATE OR REPLACE FUNCTION guard_cash_configuration_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE overlap_found boolean;
BEGIN
 IF TG_OP='DELETE' THEN
   IF OLD.approval_request_id IS NULL AND NOT EXISTS(SELECT 1 FROM payment_configuration_subjects WHERE company_id=OLD.company_id AND id=OLD.id) THEN RETURN OLD; END IF;
   RAISE EXCEPTION 'Cash configuration history is retained' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' AND OLD.approval_request_id IS NOT NULL AND NEW.approval_request_id IS NULL THEN RAISE EXCEPTION 'Approved configuration binding cannot be removed' USING ERRCODE='23514'; END IF;
 IF NEW.approval_request_id IS NULL AND NOT EXISTS(SELECT 1 FROM payment_configuration_subjects WHERE company_id=NEW.company_id AND id=NEW.id) THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='payment_method_contexts' THEN
   PERFORM 1 FROM payment_methods WHERE company_id=NEW.company_id AND id=NEW.payment_method_id FOR UPDATE NOWAIT;
   IF NOT FOUND THEN RAISE EXCEPTION 'Canonical cash method required' USING ERRCODE='23514'; END IF;
   IF TG_OP='UPDATE' AND (NEW.id,NEW.company_id,NEW.payment_method_id,NEW.branch_id,NEW.counter_id)
      IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.payment_method_id,OLD.branch_id,OLD.counter_id) THEN
     RAISE EXCEPTION 'Context identity is immutable' USING ERRCODE='23514';
   END IF;
   IF TG_OP='UPDATE' AND (NEW.active,NEW.direct_post_enabled,NEW.effective_from,NEW.effective_to)
      IS DISTINCT FROM (OLD.active,OLD.direct_post_enabled,OLD.effective_from,OLD.effective_to)
      AND NEW.approval_request_id IS NOT DISTINCT FROM OLD.approval_request_id THEN
     RAISE EXCEPTION 'Configuration change requires a new approved proposal' USING ERRCODE='23514';
   END IF;
   IF NEW.active THEN
     SELECT EXISTS(SELECT 1 FROM payment_method_contexts c WHERE c.company_id=NEW.company_id
       AND c.payment_method_id=NEW.payment_method_id AND c.branch_id=NEW.branch_id AND c.counter_id=NEW.counter_id AND c.id<>NEW.id
       AND c.active AND tstzrange(c.effective_from,c.effective_to,'[)') && tstzrange(NEW.effective_from,NEW.effective_to,'[)')) INTO overlap_found;
     IF overlap_found THEN RAISE EXCEPTION 'Cash context effective range overlaps' USING ERRCODE='23514'; END IF;
   END IF;
 ELSE
   -- Same canonical key as DocumentNumberService for this document type (SETUP-01).
   PERFORM pg_advisory_xact_lock(hashtextextended('f4-number:'||NEW.company_id::text||':'||NEW.document_type,0));
   IF TG_OP='UPDATE' AND (NEW.id,NEW.company_id,NEW.branch_id,NEW.document_type)
       IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.branch_id,OLD.document_type) THEN
     RAISE EXCEPTION 'Document sequence identity is immutable' USING ERRCODE='23514';
   END IF;
   IF TG_OP='UPDATE' AND (NEW.prefix_template,NEW.period_pattern,NEW.reset_policy,NEW.effective_from,NEW.effective_to,NEW.active,NEW.deleted_at)
       IS DISTINCT FROM (OLD.prefix_template,OLD.period_pattern,OLD.reset_policy,OLD.effective_from,OLD.effective_to,OLD.active,OLD.deleted_at)
       AND NEW.approval_request_id IS NOT DISTINCT FROM OLD.approval_request_id THEN
     RAISE EXCEPTION 'Numbering change requires a new approved proposal' USING ERRCODE='23514';
   END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION check_cash_configuration_approval() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE approved boolean;
BEGIN
 IF NEW.approval_request_id IS NULL AND NOT EXISTS(SELECT 1 FROM payment_configuration_subjects WHERE company_id=NEW.company_id AND id=NEW.id) THEN RETURN NULL; END IF;
 IF NOT NEW.active THEN RETURN NULL; END IF;
 IF TG_TABLE_NAME='payment_method_contexts' THEN
   SELECT EXISTS(SELECT 1 FROM approval_requests a WHERE a.company_id=NEW.company_id AND a.id=NEW.approval_request_id
    AND a.status='APPROVED' AND a.subject_id=NEW.id AND a.subject_type='master.payment_cash_context' AND a.action_code='master.payment_method.update'
    AND a.proposed_payload_json->>'configuration_id'=NEW.id::text
    AND a.proposed_payload_json->>'payment_method_id'=NEW.payment_method_id::text
    AND a.proposed_payload_json->>'branch_id'=NEW.branch_id::text AND a.proposed_payload_json->>'counter_id'=NEW.counter_id::text
    AND (a.proposed_payload_json->>'effective_from')::timestamptz=NEW.effective_from
    AND (a.proposed_payload_json->>'effective_to')::timestamptz IS NOT DISTINCT FROM NEW.effective_to
    AND NEW.direct_post_enabled) INTO approved;
 ELSE
   SELECT EXISTS(SELECT 1 FROM approval_requests a WHERE a.company_id=NEW.company_id AND a.id=NEW.approval_request_id
    AND a.status='APPROVED' AND a.subject_id=NEW.id AND a.subject_type='admin.payment_receipt_sequence' AND a.action_code='admin.document_sequence.create'
    AND a.proposed_payload_json->>'configuration_id'=NEW.id::text AND a.proposed_payload_json->>'branch_id'=NEW.branch_id::text
    AND COALESCE(a.proposed_payload_json->>'document_type','PAYMENT_RECEIPT')=NEW.document_type
    AND a.proposed_payload_json->>'prefix_template'=NEW.prefix_template AND a.proposed_payload_json->>'period_pattern'=NEW.period_pattern
    AND (a.proposed_payload_json->>'effective_from')::timestamptz=NEW.effective_from
    AND (a.proposed_payload_json->>'effective_to')::timestamptz IS NOT DISTINCT FROM NEW.effective_to) INTO approved;
 END IF;
 IF approved IS DISTINCT FROM true THEN RAISE EXCEPTION 'Configuration requires its matching approved request' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;

DROP TRIGGER receipt_sequence_insert_guard ON document_sequences;
DROP TRIGGER receipt_sequence_update_guard ON document_sequences;
DROP TRIGGER receipt_sequence_delete_guard ON document_sequences;
DROP TRIGGER receipt_sequence_approved ON document_sequences;
CREATE TRIGGER receipt_sequence_insert_guard BEFORE INSERT ON document_sequences
 FOR EACH ROW WHEN (NEW.document_type IN ('PAYMENT_RECEIPT','CASH_SESSION','PURCHASE_ORDER','GOODS_RECEIPT','GOODS_RECEIPT_REVERSAL')) EXECUTE FUNCTION guard_cash_configuration_write();
CREATE TRIGGER receipt_sequence_update_guard BEFORE UPDATE ON document_sequences
 FOR EACH ROW WHEN (NEW.document_type IN ('PAYMENT_RECEIPT','CASH_SESSION','PURCHASE_ORDER','GOODS_RECEIPT','GOODS_RECEIPT_REVERSAL') OR OLD.document_type IN ('PAYMENT_RECEIPT','CASH_SESSION','PURCHASE_ORDER','GOODS_RECEIPT','GOODS_RECEIPT_REVERSAL'))
 EXECUTE FUNCTION guard_cash_configuration_write();
CREATE TRIGGER receipt_sequence_delete_guard BEFORE DELETE ON document_sequences
 FOR EACH ROW WHEN (OLD.document_type IN ('PAYMENT_RECEIPT','CASH_SESSION','PURCHASE_ORDER','GOODS_RECEIPT','GOODS_RECEIPT_REVERSAL')) EXECUTE FUNCTION guard_cash_configuration_write();
CREATE CONSTRAINT TRIGGER receipt_sequence_approved AFTER INSERT OR UPDATE ON document_sequences
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.document_type IN ('PAYMENT_RECEIPT','CASH_SESSION','PURCHASE_ORDER','GOODS_RECEIPT','GOODS_RECEIPT_REVERSAL'))
 EXECUTE FUNCTION check_cash_configuration_approval();
