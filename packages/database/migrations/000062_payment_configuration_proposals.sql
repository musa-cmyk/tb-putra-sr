-- Source only. No migration apply, policy seed, role assignment, GRANT or active runtime.
CREATE TABLE payment_configuration_subjects (
 id uuid PRIMARY KEY,company_id uuid NOT NULL REFERENCES companies(id),
 kind varchar(24) NOT NULL CHECK(kind IN ('METHOD_CONTEXT','RECEIPT_SEQUENCE')),
 branch_id uuid NOT NULL,counter_id uuid,payment_method_id uuid,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),created_by uuid NOT NULL,
 CHECK((kind='METHOD_CONTEXT' AND counter_id IS NOT NULL AND payment_method_id IS NOT NULL)
    OR (kind='RECEIPT_SEQUENCE' AND counter_id IS NULL AND payment_method_id IS NULL)),
 UNIQUE(company_id,id),FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id),
 FOREIGN KEY(company_id,counter_id) REFERENCES counters(company_id,id),
 FOREIGN KEY(company_id,payment_method_id) REFERENCES payment_methods(company_id,id),
 FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id)
);
CREATE TRIGGER payment_configuration_subjects_immutable BEFORE UPDATE OR DELETE ON payment_configuration_subjects
 FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER payment_configuration_subjects_no_truncate BEFORE TRUNCATE ON payment_configuration_subjects
 FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();
ALTER TABLE payment_method_contexts ADD COLUMN approval_request_id uuid;
ALTER TABLE payment_method_contexts ADD FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id);
ALTER TABLE document_sequences ADD COLUMN approval_request_id uuid;
ALTER TABLE document_sequences ADD FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id);
CREATE FUNCTION guard_cash_configuration_write() RETURNS trigger LANGUAGE plpgsql AS $$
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
   -- Same canonical key as DocumentNumberService; no change to unrelated document types.
   PERFORM pg_advisory_xact_lock(hashtextextended('f4-number:'||NEW.company_id::text||':PAYMENT_RECEIPT',0));
   IF TG_OP='UPDATE' AND (NEW.id,NEW.company_id,NEW.branch_id,NEW.document_type)
       IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.branch_id,OLD.document_type) THEN
     RAISE EXCEPTION 'Receipt sequence identity is immutable' USING ERRCODE='23514';
   END IF;
   IF TG_OP='UPDATE' AND (NEW.prefix_template,NEW.period_pattern,NEW.reset_policy,NEW.effective_from,NEW.effective_to,NEW.active,NEW.deleted_at)
       IS DISTINCT FROM (OLD.prefix_template,OLD.period_pattern,OLD.reset_policy,OLD.effective_from,OLD.effective_to,OLD.active,OLD.deleted_at)
       AND NEW.approval_request_id IS NOT DISTINCT FROM OLD.approval_request_id THEN
     RAISE EXCEPTION 'Numbering change requires a new approved proposal' USING ERRCODE='23514';
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payment_method_contexts_write_guard BEFORE INSERT OR UPDATE ON payment_method_contexts
 FOR EACH ROW EXECUTE FUNCTION guard_cash_configuration_write();
CREATE TRIGGER payment_method_contexts_delete_guard BEFORE DELETE ON payment_method_contexts
 FOR EACH ROW EXECUTE FUNCTION guard_cash_configuration_write();
CREATE TRIGGER receipt_sequence_insert_guard BEFORE INSERT ON document_sequences
 FOR EACH ROW WHEN (NEW.document_type='PAYMENT_RECEIPT') EXECUTE FUNCTION guard_cash_configuration_write();
CREATE TRIGGER receipt_sequence_update_guard BEFORE UPDATE ON document_sequences
 FOR EACH ROW WHEN (NEW.document_type='PAYMENT_RECEIPT' OR OLD.document_type='PAYMENT_RECEIPT') EXECUTE FUNCTION guard_cash_configuration_write();
CREATE TRIGGER receipt_sequence_delete_guard BEFORE DELETE ON document_sequences
 FOR EACH ROW WHEN (OLD.document_type='PAYMENT_RECEIPT') EXECUTE FUNCTION guard_cash_configuration_write();
CREATE FUNCTION check_cash_configuration_approval() RETURNS trigger LANGUAGE plpgsql AS $$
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
    AND a.proposed_payload_json->>'prefix_template'=NEW.prefix_template AND a.proposed_payload_json->>'period_pattern'=NEW.period_pattern
    AND (a.proposed_payload_json->>'effective_from')::timestamptz=NEW.effective_from
    AND (a.proposed_payload_json->>'effective_to')::timestamptz IS NOT DISTINCT FROM NEW.effective_to) INTO approved;
 END IF;
 IF approved IS DISTINCT FROM true THEN RAISE EXCEPTION 'Configuration requires its matching approved request' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER payment_method_contexts_approved AFTER INSERT OR UPDATE ON payment_method_contexts
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_cash_configuration_approval();
CREATE CONSTRAINT TRIGGER receipt_sequence_approved AFTER INSERT OR UPDATE ON document_sequences
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.document_type='PAYMENT_RECEIPT') EXECUTE FUNCTION check_cash_configuration_approval();
