-- DLV-02a: posting a delivery sale (SAL-07 "finalize financial document"; BR-09.03/09.04;
-- Owner decision OPERATIONS_POLICY_OWNER_DECISION_2026-11-26). A DELIVERY order that is CONFIRMED or
-- APPROVED (all lines reserved at confirm) may now be posted: the invoice and its receivable entry
-- are created exactly as for pickup, but no stock leaves the warehouse — every line keeps its full,
-- unconsumed reservation until dispatch (a later slice). Credit (CRD-01b) is allowed for delivery.
-- Fees on the order (ongkir, DLV-02 policy) stay zero here; they come in a later slice.
-- Additive: no new permission, grant, seed or policy; pickup behaviour is unchanged.

-- A delivery posting has no inventory posting yet; pickup still must have one (guarded below).
ALTER TABLE sales_order_postings ALTER COLUMN inventory_posting_id DROP NOT NULL;

-- Sales header guard: identical to 000081 except (1) POSTED allows DELIVERY with its intact
-- reservations and no inventory posting, (2) a CREDIT confirm no longer requires PICKUP.
CREATE OR REPLACE FUNCTION guard_sales_demo_confirm_header()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE witness sales_order_confirmations%ROWTYPE; manual jsonb; cancelled sales_order_cancellations%ROWTYPE; attempt sales_order_approval_attempts%ROWTYPE; outcome sales_order_approval_outcomes%ROWTYPE; posting sales_order_postings%ROWTYPE; voided sales_order_voids%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'sales history is preserved' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' AND NEW.status<>'DRAFT' THEN RAISE EXCEPTION 'sales writer is unavailable' USING ERRCODE='23514'; END IF;
  -- SIP-A (CMD-03/SAL-07): CONFIRMED/APPROVED pickup -> POSTED only with an atomic posting witness.
  IF TG_OP='UPDATE' AND OLD.status IN ('CONFIRMED','APPROVED') AND NEW.status='POSTED' THEN
    SELECT * INTO posting FROM sales_order_postings WHERE company_id=NEW.company_id AND sales_order_id=NEW.id;
    IF NOT sales_runtime_permitted(NEW.company_id)
      OR posting.id IS NULL OR posting.posting_txid<>txid_current()
      OR posting.order_version_before<>OLD.version_no OR posting.order_version_after<>NEW.version_no
      OR NEW.updated_by IS DISTINCT FROM posting.actor_id OR NEW.posted_by IS DISTINCT FROM posting.actor_id
      OR NEW.posted_at IS DISTINCT FROM posting.posted_at
      OR NEW.fulfillment_type NOT IN ('PICKUP','DELIVERY') OR coalesce(NEW.settlement_intent,'') NOT IN ('CASH','CREDIT')
      OR (NEW.settlement_intent='CREDIT' AND NOT EXISTS(SELECT 1 FROM sales_credit_postings k
        WHERE k.company_id=NEW.company_id AND k.sales_order_id=NEW.id AND k.sales_invoice_id=posting.sales_invoice_id
          AND k.posting_txid=txid_current() AND k.posted_at=posting.posted_at))
      OR NEW.customer_id IS NULL OR NEW.payment_status<>'NOT_STARTED' OR NEW.fee_total<>0
      -- Pickup issues stock now and holds no reservation; delivery (DLV-02a, BR-09.03/09.04) keeps
      -- every line's full, unconsumed reservation and issues nothing until dispatch.
      OR (NEW.fulfillment_type='PICKUP' AND (posting.inventory_posting_id IS NULL
        OR EXISTS(SELECT 1 FROM stock_reservations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id AND status IN('ACTIVE','PARTIAL'))))
      OR (NEW.fulfillment_type='DELIVERY' AND (posting.inventory_posting_id IS NOT NULL
        OR EXISTS(SELECT 1 FROM stock_reservations r WHERE r.company_id=NEW.company_id AND r.sales_order_id=NEW.id
          AND (r.status<>'ACTIVE' OR r.quantity_consumed_base<>0))
        OR EXISTS(SELECT 1 FROM sales_order_items i WHERE i.company_id=NEW.company_id AND i.sales_order_id=NEW.id
          AND (SELECT count(*) FROM stock_reservations r WHERE r.company_id=i.company_id AND r.sales_order_id=NEW.id
            AND r.sales_order_item_id=i.id AND r.status='ACTIVE' AND r.sku_id=i.sku_id
            AND r.stock_location_id=i.stock_location_id AND r.quantity_reserved_base=i.qty_base)<>1)))
      OR NOT ((OLD.status='CONFIRMED' AND EXISTS(SELECT 1 FROM sales_order_confirmations c WHERE c.company_id=NEW.company_id AND c.sales_order_id=NEW.id AND c.order_version_after=OLD.version_no))
           OR (OLD.status='APPROVED' AND EXISTS(SELECT 1 FROM sales_order_approval_outcomes x WHERE x.company_id=NEW.company_id AND x.sales_order_id=NEW.id AND x.resolution='APPROVE' AND x.order_version_after=OLD.version_no)))
      OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by','posted_at','posted_by']) IS DISTINCT FROM
         (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by','posted_at','posted_by'])
    THEN RAISE EXCEPTION 'Sales posting requires an atomic posting witness and unchanged business fields' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  -- VOID-01 (SAL-09): POSTED -> VOID only with this transaction's posted void witness; only the
  -- status, version and cancellation stamp change.
  IF TG_OP='UPDATE' AND OLD.status='POSTED' AND NEW.status='VOID' THEN
    SELECT * INTO voided FROM sales_order_voids WHERE company_id=NEW.company_id AND sales_order_id=NEW.id AND status='POSTED';
    IF voided.id IS NULL OR voided.void_txid<>txid_current()
      OR voided.order_version_before<>OLD.version_no OR voided.order_version_after<>NEW.version_no
      OR NEW.updated_by IS DISTINCT FROM voided.posted_by OR NEW.cancelled_by IS DISTINCT FROM voided.posted_by
      OR NEW.cancelled_at IS DISTINCT FROM voided.posted_at OR NEW.cancel_reason_code_id IS DISTINCT FROM voided.reason_code_id
      OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by','cancelled_at','cancelled_by','cancel_reason_code_id']) IS DISTINCT FROM
         (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by','cancelled_at','cancelled_by','cancel_reason_code_id'])
    THEN RAISE EXCEPTION 'Sales void requires its posted void witness and unchanged business fields' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.posted_at IS NOT NULL OR NEW.posted_by IS NOT NULL THEN
    RAISE EXCEPTION 'sales posting is unavailable' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.status IN('DRAFT','RETURNED') AND NEW.status='PENDING_APPROVAL' THEN
      SELECT * INTO attempt FROM sales_order_approval_attempts WHERE company_id=NEW.company_id AND sales_order_id=NEW.id AND pending_version=NEW.version_no;
      IF attempt.id IS NULL OR attempt.attempt_txid<>txid_current() OR attempt.source_version<>OLD.version_no OR NEW.updated_by<>attempt.maker_id
        OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by'])
      THEN RAISE EXCEPTION 'Pending requires an atomic unchanged order attempt' USING ERRCODE='23514'; END IF;
      RETURN NEW;
    END IF;
    IF OLD.status='PENDING_APPROVAL' AND NEW.status IN('RETURNED','APPROVED','CANCELLED') THEN
      SELECT * INTO outcome FROM sales_order_approval_outcomes WHERE company_id=NEW.company_id AND sales_order_id=NEW.id AND order_version_before=OLD.version_no;
      IF outcome.id IS NULL OR outcome.outcome_txid<>txid_current() OR outcome.order_version_after<>NEW.version_no OR outcome.actor_id<>NEW.updated_by
        OR NEW.status IS DISTINCT FROM outcome.result_json->>'status' OR NEW.payment_status<>'NOT_STARTED' OR NEW.posted_at IS NOT NULL OR NEW.posted_by IS NOT NULL
      THEN RAISE EXCEPTION 'Pending outcome witness required' USING ERRCODE='23514'; END IF;
      IF outcome.resolution='APPROVE' THEN
        SELECT * INTO witness FROM sales_order_confirmations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id;
        IF witness.id IS NULL OR witness.confirmation_txid<>txid_current() OR witness.order_version_before<>OLD.version_no OR witness.order_version_after<>NEW.version_no OR witness.actor_id<>NEW.updated_by
          OR witness.snapshot_json->>'approval_attempt_id' IS DISTINCT FROM outcome.attempt_id::text
          OR witness.snapshot_json->>'approval_request_id' IS DISTINCT FROM outcome.approval_request_id::text
        THEN RAISE EXCEPTION 'Approved confirmation witness required' USING ERRCODE='23514'; END IF;
        IF NEW.status<>'APPROVED' OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by','subtotal','discount_total','tax_total','fee_total','rounding_adjustment','grand_total']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by','subtotal','discount_total','tax_total','fee_total','rounding_adjustment','grand_total'])
          OR NEW.subtotal IS DISTINCT FROM (outcome.snapshot_json->'snapshot'->'totals'->>'subtotal')::numeric
          OR NEW.discount_total IS DISTINCT FROM (outcome.snapshot_json->'snapshot'->'totals'->>'discount_total')::numeric
          OR NEW.tax_total IS DISTINCT FROM (outcome.snapshot_json->'snapshot'->'totals'->>'tax_total')::numeric
          OR NEW.fee_total IS DISTINCT FROM (outcome.snapshot_json->'snapshot'->'totals'->>'fee_total')::numeric
          OR NEW.rounding_adjustment IS DISTINCT FROM (outcome.snapshot_json->'snapshot'->'totals'->>'rounding_adjustment')::numeric
          OR NEW.grand_total IS DISTINCT FROM (outcome.snapshot_json->'snapshot'->'totals'->>'grand_total')::numeric
        THEN RAISE EXCEPTION 'Approved values must match canonical checked outcome' USING ERRCODE='23514'; END IF;
      ELSIF outcome.resolution='CANCEL' THEN
        SELECT * INTO cancelled FROM sales_order_cancellations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id;
        IF NEW.status<>'CANCELLED' OR cancelled.id IS NULL OR cancelled.cancellation_txid<>txid_current() OR cancelled.actor_id<>NEW.cancelled_by OR cancelled.actor_id<>NEW.updated_by OR cancelled.reason_code_id<>NEW.cancel_reason_code_id OR cancelled.cancelled_at IS DISTINCT FROM NEW.cancelled_at
          OR cancelled.order_version_before<>OLD.version_no OR cancelled.order_version_after<>NEW.version_no
          OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by','cancelled_at','cancelled_by','cancel_reason_code_id']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by','cancelled_at','cancelled_by','cancel_reason_code_id'])
        THEN RAISE EXCEPTION 'Recovery cancellation witness required' USING ERRCODE='23514'; END IF;
      ELSIF NEW.status<>'RETURNED' OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by']) THEN
        RAISE EXCEPTION 'Return/revise cannot change commercial values' USING ERRCODE='23514';
      END IF;
      IF outcome.resolution='APPROVE' AND NEW.fulfillment_type='DELIVERY' THEN
        IF jsonb_typeof(witness.snapshot_json->'reservations') IS DISTINCT FROM 'array' OR jsonb_array_length(witness.snapshot_json->'reservations')<1
          OR jsonb_array_length(witness.snapshot_json->'reservations')<>(SELECT count(*) FROM sales_order_items WHERE company_id=NEW.company_id AND sales_order_id=NEW.id)
          OR (SELECT count(*) FROM stock_reservations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id AND status='ACTIVE' AND reservation_txid=txid_current())<>jsonb_array_length(witness.snapshot_json->'reservations')
          OR EXISTS(SELECT 1 FROM stock_reservations r WHERE r.company_id=NEW.company_id AND r.sales_order_id=NEW.id AND NOT(outcome.result_json->'reservation_ids' ? r.id::text))
        THEN RAISE EXCEPTION 'Approved delivery must reserve all lines atomically' USING ERRCODE='23514'; END IF;
      ELSIF EXISTS(SELECT 1 FROM stock_reservations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id AND status IN('ACTIVE','PARTIAL')) THEN
        RAISE EXCEPTION 'Non-effective order cannot retain active reservations' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END IF;
    IF OLD.status IN ('DRAFT','RETURNED') AND NEW.status='CONFIRMED' THEN
        SELECT * INTO witness FROM sales_order_confirmations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id;
      IF NOT sales_runtime_permitted(NEW.company_id)
        OR witness.id IS NULL OR witness.confirmation_txid<>txid_current()
        OR witness.order_version_before<>OLD.version_no OR witness.order_version_after<>NEW.version_no
        OR witness.actor_id IS DISTINCT FROM NEW.updated_by
        OR coalesce(NEW.settlement_intent,'') NOT IN ('CASH','CREDIT')
        OR (NEW.settlement_intent='CREDIT' AND (NEW.customer_id IS NULL
          OR NOT EXISTS(SELECT 1 FROM customer_credit_profiles k WHERE k.company_id=NEW.company_id
            AND k.customer_id=NEW.customer_id AND k.credit_status='ACTIVE' AND k.payment_term_days>0 AND k.credit_limit>0
            AND witness.snapshot_json->'credit'->>'profile_id'=k.id::text
            AND (witness.snapshot_json->'credit'->>'version_no')::integer=k.version_no)))
        OR NEW.fulfillment_type NOT IN('PICKUP','DELIVERY') OR NEW.payment_status<>'NOT_STARTED'
        OR (NEW.customer_id IS NULL AND coalesce(witness.snapshot_json->'customer_binding','null'::jsonb)<>'null'::jsonb)
        OR (NEW.customer_id IS NOT NULL AND (
          NOT EXISTS(SELECT 1 FROM customers c JOIN customer_types t ON t.company_id=c.company_id AND t.id=c.customer_type_id
            WHERE c.company_id=NEW.company_id AND c.id=NEW.customer_id AND c.active AND c.deleted_at IS NULL AND t.active AND t.deleted_at IS NULL
              AND witness.snapshot_json->'customer_binding'->>'id'=c.id::text
              AND (witness.snapshot_json->'customer_binding'->>'version_no')::integer=c.version_no
              AND witness.snapshot_json->'customer_binding'->>'customer_type_id'=t.id::text
              AND (witness.snapshot_json->'customer_binding'->>'customer_type_version_no')::integer=t.version_no)
          OR jsonb_typeof(witness.snapshot_json->'lines') IS DISTINCT FROM 'array'
          OR jsonb_array_length(witness.snapshot_json->'lines')<>(SELECT count(*) FROM sales_order_items WHERE company_id=NEW.company_id AND sales_order_id=NEW.id)
          OR EXISTS(SELECT 1 FROM jsonb_array_elements(witness.snapshot_json->'lines') l
            WHERE l->'quote'->'context'->>'customer_id' IS DISTINCT FROM NEW.customer_id::text
              OR l->'quote'->'context'->>'customer_type_id' IS DISTINCT FROM witness.snapshot_json->'customer_binding'->>'customer_type_id')))
        OR NEW.fee_total<>0
        OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by']) IS DISTINCT FROM
           (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by']) THEN
        RAISE EXCEPTION 'demo confirm witness or unchanged business fields required' USING ERRCODE='23514';
      END IF;
      IF NEW.fulfillment_type='DELIVERY' THEN
        IF jsonb_typeof(witness.snapshot_json->'reservations') IS DISTINCT FROM 'array'
          OR jsonb_array_length(witness.snapshot_json->'reservations')<1
          OR jsonb_typeof(witness.result_json->'reservation_ids') IS DISTINCT FROM 'array'
          OR jsonb_array_length(witness.result_json->'reservation_ids')<>jsonb_array_length(witness.snapshot_json->'reservations')
          OR jsonb_array_length(witness.snapshot_json->'reservations')<>(SELECT count(*) FROM sales_order_items WHERE company_id=NEW.company_id AND sales_order_id=NEW.id)
          OR (SELECT count(*) FROM stock_reservations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id AND status='ACTIVE' AND reservation_txid=txid_current())<>jsonb_array_length(witness.snapshot_json->'reservations')
          OR EXISTS(SELECT 1 FROM stock_reservations r WHERE r.company_id=NEW.company_id AND r.sales_order_id=NEW.id AND NOT(witness.result_json->'reservation_ids' ? r.id::text))
        THEN RAISE EXCEPTION 'Every delivery line must be reserved atomically' USING ERRCODE='23514'; END IF;
      ELSIF EXISTS(SELECT 1 FROM stock_reservations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id) THEN
        RAISE EXCEPTION 'Pickup cannot reserve stock' USING ERRCODE='23514';
      END IF;
      manual:=witness.snapshot_json->'manual_price';
      IF (manual IS NOT NULL AND manual<>'null'::jsonb) THEN
        IF jsonb_typeof(manual)<>'object' OR NOT EXISTS(
          SELECT 1 FROM sales_manual_price_applications a JOIN sales_manual_price_proposals p
            ON p.company_id=a.company_id AND p.id=a.proposal_id
          WHERE a.company_id=NEW.company_id AND a.sales_order_id=NEW.id AND a.order_version_after=OLD.version_no
            AND a.id::text=manual->>'application_id' AND p.id::text=manual->>'proposal_id'
            AND a.snapshot_hash=manual->>'proposal_snapshot_hash' AND p.snapshot_hash=a.snapshot_hash
            AND p.order_version=a.order_version_before AND a.order_version_after=a.order_version_before+1
            AND (manual->>'order_version_after')::integer=a.order_version_after
            AND (manual->>'order_version_before')::integer=a.order_version_before
            AND (p.snapshot_json->'totals'->>'grand_total')::numeric=NEW.grand_total
            AND (p.snapshot_json->'totals'->>'discount_total')::numeric=NEW.discount_total
        ) THEN RAISE EXCEPTION 'manual confirm requires canonical application witness' USING ERRCODE='23514'; END IF;
      ELSIF NEW.discount_total<>0 THEN
        RAISE EXCEPTION 'discount confirm requires canonical application witness' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END IF;
    IF OLD.status IN('DRAFT','CONFIRMED','APPROVED') AND NEW.status='CANCELLED' THEN
        SELECT * INTO cancelled FROM sales_order_cancellations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id;
      IF NOT sales_runtime_permitted(NEW.company_id) OR cancelled.id IS NULL OR cancelled.cancellation_txid<>txid_current()
        OR cancelled.order_version_before<>OLD.version_no OR cancelled.order_version_after<>NEW.version_no
        OR NEW.cancelled_at IS DISTINCT FROM cancelled.cancelled_at OR NEW.cancelled_by IS DISTINCT FROM cancelled.actor_id
        OR NEW.cancel_reason_code_id IS DISTINCT FROM cancelled.reason_code_id OR NEW.updated_by IS DISTINCT FROM cancelled.actor_id
        OR NEW.payment_status<>'NOT_STARTED' OR NEW.posted_at IS NOT NULL OR NEW.posted_by IS NOT NULL
        OR EXISTS(SELECT 1 FROM stock_reservations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id AND status IN('ACTIVE','PARTIAL'))
        OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by','cancelled_at','cancelled_by','cancel_reason_code_id']) IS DISTINCT FROM
           (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by','cancelled_at','cancelled_by','cancel_reason_code_id'])
      THEN RAISE EXCEPTION 'Sales cancellation requires atomic release witness and unchanged business fields' USING ERRCODE='23514'; END IF;
      RETURN NEW;
    END IF;
    IF OLD.status NOT IN ('DRAFT','RETURNED') OR NEW.status<>OLD.status
      OR NEW.id<>OLD.id OR NEW.company_id<>OLD.company_id OR NEW.branch_id<>OLD.branch_id
      OR NEW.document_no<>OLD.document_no OR NEW.created_by<>OLD.created_by OR NEW.created_at<>OLD.created_at THEN
      RAISE EXCEPTION 'sales writer is unavailable or immutable identity changed' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $function$;

-- Credit posting reconciliation: identical to 000081 except DELIVERY credit sales are accepted.
CREATE OR REPLACE FUNCTION check_sales_credit_posting() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e record; o record;
BEGIN
  SELECT * INTO e FROM customer_credit_exposure(NEW.company_id,NEW.customer_id,NEW.sales_invoice_id,7);
  -- Always assigned (all NULL without an override) so the checks below can read it.
  SELECT * INTO o FROM sales_credit_overrides WHERE company_id=NEW.company_id AND id=NEW.override_id;
  IF NOT EXISTS(SELECT 1 FROM sales_orders s WHERE s.company_id=NEW.company_id AND s.id=NEW.sales_order_id
       AND s.status='POSTED' AND s.settlement_intent='CREDIT' AND s.fulfillment_type IN ('PICKUP','DELIVERY')
       AND s.customer_id=NEW.customer_id AND s.grand_total=NEW.grand_total)
    OR NOT EXISTS(SELECT 1 FROM sales_order_postings p WHERE p.company_id=NEW.company_id AND p.sales_order_id=NEW.sales_order_id
       AND p.sales_invoice_id=NEW.sales_invoice_id AND p.posting_txid=NEW.posting_txid)
    OR NOT EXISTS(SELECT 1 FROM sales_invoices i WHERE i.company_id=NEW.company_id AND i.id=NEW.sales_invoice_id
       AND i.status='POSTED' AND i.customer_id=NEW.customer_id AND i.invoice_date=NEW.invoice_date
       AND i.due_date=NEW.due_date AND i.original_amount=NEW.grand_total)
    OR (SELECT count(*) FROM receivable_ledger r WHERE r.company_id=NEW.company_id AND r.sales_invoice_id=NEW.sales_invoice_id
       AND r.entry_type='INVOICE' AND r.amount_delta=NEW.grand_total AND r.due_date=NEW.due_date)<>1
    OR NOT EXISTS(SELECT 1 FROM customer_credit_profiles c WHERE c.company_id=NEW.company_id AND c.id=NEW.credit_profile_id
       AND c.customer_id=NEW.customer_id AND c.credit_status='ACTIVE' AND c.version_no=NEW.profile_version
       AND c.credit_limit=NEW.credit_limit AND c.payment_term_days=NEW.payment_term_days)
    OR (NEW.override_id IS NULL AND (e.outstanding+NEW.grand_total>NEW.credit_limit OR e.overdue_invoices>0))
    OR (NEW.override_id IS NOT NULL AND (o.status IS DISTINCT FROM 'USED' OR o.used_txid IS DISTINCT FROM NEW.posting_txid
       OR o.sales_order_id<>NEW.sales_order_id OR o.customer_id<>NEW.customer_id OR o.amount_limit<>NEW.grand_total
       OR o.credit_profile_id<>NEW.credit_profile_id OR o.used_at>=o.expires_at
       OR e.outstanding>o.exposure_at_request OR e.overdue_invoices>o.overdue_invoices_at_request
       OR o.order_version<>(SELECT order_version_before FROM sales_order_postings WHERE company_id=NEW.company_id AND sales_order_id=NEW.sales_order_id)))
  THEN RAISE EXCEPTION 'Credit sale requires its active profile, due date by term and a held limit or a used override' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;

-- Delivery reservation source guard: identical to 000047 except a CREDIT delivery may reserve.
CREATE OR REPLACE FUNCTION guard_sales_reservation_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE witness sales_order_confirmations%ROWTYPE; cancelled sales_order_cancellations%ROWTYPE; config sales_reservation_policies%ROWTYPE; old_item jsonb;
BEGIN
 IF TG_OP='UPDATE' AND OLD.sales_order_id IS NOT NULL THEN
   IF (NEW.sales_order_id,NEW.sales_order_item_id,NEW.reservation_policy_id,NEW.expires_at,NEW.reservation_txid)
      IS DISTINCT FROM (OLD.sales_order_id,OLD.sales_order_item_id,OLD.reservation_policy_id,OLD.expires_at,OLD.reservation_txid)
   THEN RAISE EXCEPTION 'Sales reservation source and policy are immutable' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.sales_order_id IS NULL THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' THEN
   SELECT * INTO witness FROM sales_order_confirmations WHERE company_id=NEW.company_id AND sales_order_id=NEW.sales_order_id;
   SELECT * INTO config FROM sales_reservation_policies WHERE company_id=NEW.company_id AND id=NEW.reservation_policy_id;
   SELECT item INTO old_item FROM jsonb_array_elements(witness.snapshot_json->'reservations') item WHERE item->>'id'=NEW.id::text;
   IF witness.id IS NULL OR witness.confirmation_txid<>txid_current() OR NEW.reservation_txid<>txid_current()
     OR NEW.created_by IS DISTINCT FROM witness.actor_id OR witness.snapshot_json->>'as_of' IS NULL
     OR NEW.status<>'ACTIVE' OR NEW.quantity_consumed_base<>0 OR NEW.version_no<>1 OR NEW.released_at IS NOT NULL OR NEW.released_by IS NOT NULL
     OR old_item IS NULL OR old_item->>'line_id' IS DISTINCT FROM NEW.sales_order_item_id::text
     OR old_item->>'sku_id' IS DISTINCT FROM NEW.sku_id::text OR old_item->>'stock_location_id' IS DISTINCT FROM NEW.stock_location_id::text
     OR (old_item->>'qty_base')::numeric IS DISTINCT FROM NEW.quantity_reserved_base
     OR (old_item->>'expires_at')::timestamptz IS DISTINCT FROM NEW.expires_at
     OR config.id IS NULL OR NOT config.active OR config.timing<>'ON_CONFIRM'
     OR config.effective_from>(witness.snapshot_json->>'as_of')::timestamptz
     OR (config.effective_to IS NOT NULL AND config.effective_to<=(witness.snapshot_json->>'as_of')::timestamptz)
     OR NOT EXISTS(SELECT 1 FROM approval_requests r WHERE r.company_id=config.company_id AND r.id=config.approval_request_id
       AND r.status='APPROVED' AND r.subject_type='sales.reservation_policy' AND r.subject_id=config.id AND r.action_code='sales.reservation_policy.activate')
     OR witness.snapshot_json->'reservation_policy'->>'id' IS DISTINCT FROM config.id::text
     OR (witness.snapshot_json->'reservation_policy'->>'version_no')::integer IS DISTINCT FROM config.version_no
     OR (config.expiry_mode='MANUAL_RELEASE' AND NEW.expires_at IS NOT NULL)
     OR (config.expiry_mode='FIXED_DURATION' AND NEW.expires_at IS DISTINCT FROM (witness.snapshot_json->>'as_of')::timestamptz+make_interval(secs=>config.expiry_seconds))
     OR NOT EXISTS(SELECT 1 FROM sales_orders o JOIN sales_order_items l ON l.company_id=o.company_id AND l.sales_order_id=o.id
       WHERE o.company_id=NEW.company_id AND o.id=NEW.sales_order_id AND l.id=NEW.sales_order_item_id AND (o.status IN('DRAFT','RETURNED') OR (o.status='PENDING_APPROVAL' AND EXISTS(SELECT 1 FROM sales_order_approval_outcomes x WHERE x.company_id=o.company_id AND x.sales_order_id=o.id AND x.resolution='APPROVE' AND x.outcome_txid=txid_current() AND x.order_version_before=o.version_no AND x.actor_id=NEW.created_by AND witness.snapshot_json->>'approval_attempt_id'=x.attempt_id::text)))
       AND o.version_no=witness.order_version_before AND o.fulfillment_type='DELIVERY' AND o.settlement_intent IN ('CASH','CREDIT')
       AND l.sku_id=NEW.sku_id AND l.stock_location_id=NEW.stock_location_id AND l.qty_base=NEW.quantity_reserved_base)
   THEN RAISE EXCEPTION 'Sales reservation requires canonical confirmation witness, line and policy' USING ERRCODE='23514'; END IF;
 ELSE
   SELECT * INTO cancelled FROM sales_order_cancellations WHERE company_id=NEW.company_id AND sales_order_id=NEW.sales_order_id;
   IF OLD.status NOT IN('ACTIVE','PARTIAL') OR NEW.status<>'CANCELLED' OR OLD.quantity_consumed_base<>0 OR NEW.quantity_consumed_base<>OLD.quantity_consumed_base
     OR cancelled.id IS NULL OR cancelled.cancellation_txid<>txid_current() OR NEW.released_by IS DISTINCT FROM cancelled.actor_id
     OR NEW.released_at IS DISTINCT FROM cancelled.cancelled_at
     OR NOT (cancelled.result_json->'released_reservation_ids' ? NEW.id::text)
   THEN RAISE EXCEPTION 'Sales reservation release requires same-transaction cancellation witness' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
