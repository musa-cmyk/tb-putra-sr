-- VOID-01 (Owner decisions 2026-11-22, NEXT-01 "Cetak struk & batal transaksi"; Lock API SAL-09
-- POST /sales-orders/{orderId}/void, permission sales.order.void, state POSTED -> VOID).
-- BR-00.02 / BR-04.11: a posted pickup sale already issued stock (and may be paid), so it is
-- never edited or deleted. The cashier requests; an independent checker (Pemeriksa) approves
-- through F0-B; activation reverses every effect in ONE transaction with compensating records:
--   * inventory: one REVERSAL posting returning each line at its original cost;
--   * receivable: INVOICE_VOID (-original) plus VOID_REFUND (+paid) so the invoice nets to zero;
--   * cash: one SALES_VOID_REFUND movement (-paid) in the requesting cashier's open drawer;
--   * invoice POSTED -> REVERSED, order POSTED -> VOID.
-- Additive only: one catalog permission (no grant), one witness table, guards. Same-day window
-- (BR-SAL-10, Owner decision) is enforced by the service at request and activation time.
INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000924','sales.order.void','sales.order','void','Ajukan pembatalan penjualan yang sudah diposting (wajib disetujui pemeriksa)',true)
ON CONFLICT(code) DO NOTHING;

CREATE TABLE sales_order_voids (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  sales_order_id uuid NOT NULL,
  sales_invoice_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  counter_id uuid NOT NULL,
  status varchar(16) NOT NULL CHECK(status IN ('REQUESTED','POSTED','LAPSED')),
  version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  reason_code_id uuid NOT NULL,
  note varchar(500) CHECK(note IS NULL OR length(btrim(note))>0),
  refund_amount numeric(19,2) NOT NULL CHECK(refund_amount>=0),
  refund_cash_session_id uuid,
  requested_by uuid NOT NULL,
  requested_session_id uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  approval_request_id uuid,
  snapshot_json jsonb NOT NULL CHECK(jsonb_typeof(snapshot_json)='object'),
  snapshot_hash char(64) NOT NULL CHECK(snapshot_hash ~ '^[a-f0-9]{64}$'),
  void_txid bigint,
  order_version_before integer,
  order_version_after integer,
  inventory_posting_id uuid,
  receivable_posting_id uuid,
  cash_posting_id uuid,
  posted_at timestamptz,
  posted_by uuid,
  lapsed_at timestamptz,
  UNIQUE(company_id,id),
  CHECK((refund_amount=0)=(refund_cash_session_id IS NULL)),
  CHECK(status<>'POSTED' OR (void_txid IS NOT NULL AND order_version_before IS NOT NULL
    AND order_version_after=order_version_before+1 AND inventory_posting_id IS NOT NULL
    AND receivable_posting_id IS NOT NULL AND posted_at IS NOT NULL AND posted_by IS NOT NULL
    AND approval_request_id IS NOT NULL AND (refund_amount=0)=(cash_posting_id IS NULL))),
  CHECK(status<>'LAPSED' OR lapsed_at IS NOT NULL),
  FOREIGN KEY(company_id,sales_order_id) REFERENCES sales_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sales_invoice_id) REFERENCES sales_invoices(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,reason_code_id) REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,refund_cash_session_id) REFERENCES cash_sessions(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,requested_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,posted_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,inventory_posting_id) REFERENCES inventory_postings(company_id,id) ON DELETE RESTRICT
);
-- At most one open or completed void per sale; a rejected/returned request lapses first.
CREATE UNIQUE INDEX sales_order_voids_live_uq ON sales_order_voids(company_id,sales_order_id)
  WHERE status IN ('REQUESTED','POSTED');
CREATE INDEX sales_order_voids_invoice_idx ON sales_order_voids(company_id,sales_invoice_id);
CREATE INDEX sales_order_voids_approval_idx ON sales_order_voids(company_id,approval_request_id);

-- Witness rows keep their request facts forever. REQUESTED binds its approval request once;
-- REQUESTED -> POSTED only inside the activating transaction; REQUESTED -> LAPSED only after the
-- checker ended the request without approval. POSTED and LAPSED rows never change again.
CREATE FUNCTION guard_sales_order_void() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE request_status text;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Sales void history is preserved' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'REQUESTED' OR NEW.version_no<>1 OR NEW.approval_request_id IS NOT NULL
      OR NEW.void_txid IS NOT NULL OR NEW.order_version_before IS NOT NULL OR NEW.order_version_after IS NOT NULL
      OR NEW.inventory_posting_id IS NOT NULL OR NEW.receivable_posting_id IS NOT NULL OR NEW.cash_posting_id IS NOT NULL
      OR NEW.posted_at IS NOT NULL OR NEW.posted_by IS NOT NULL OR NEW.lapsed_at IS NOT NULL THEN
      RAISE EXCEPTION 'A void starts as an unbound request' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status<>'REQUESTED'
    OR (NEW.id,NEW.company_id,NEW.sales_order_id,NEW.sales_invoice_id,NEW.branch_id,NEW.counter_id,
        NEW.reason_code_id,NEW.note,NEW.refund_amount,NEW.refund_cash_session_id,NEW.requested_by,
        NEW.requested_session_id,NEW.requested_at,NEW.snapshot_json,NEW.snapshot_hash)
       IS DISTINCT FROM
       (OLD.id,OLD.company_id,OLD.sales_order_id,OLD.sales_invoice_id,OLD.branch_id,OLD.counter_id,
        OLD.reason_code_id,OLD.note,OLD.refund_amount,OLD.refund_cash_session_id,OLD.requested_by,
        OLD.requested_session_id,OLD.requested_at,OLD.snapshot_json,OLD.snapshot_hash) THEN
    RAISE EXCEPTION 'Sales void request is immutable' USING ERRCODE='23514';
  END IF;
  IF NEW.status='REQUESTED' THEN
    IF OLD.approval_request_id IS NOT NULL OR NEW.approval_request_id IS NULL OR NEW.version_no<>OLD.version_no
      OR (to_jsonb(NEW)-'approval_request_id') IS DISTINCT FROM (to_jsonb(OLD)-'approval_request_id') THEN
      RAISE EXCEPTION 'A void request binds its approval request exactly once' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.version_no<>OLD.version_no+1 OR NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id
    OR OLD.approval_request_id IS NULL THEN
    RAISE EXCEPTION 'Void outcome must keep its approval request and advance the version' USING ERRCODE='23514';
  END IF;
  SELECT status INTO request_status FROM approval_requests
    WHERE company_id=NEW.company_id AND id=NEW.approval_request_id;
  IF NEW.status='LAPSED' THEN
    IF request_status NOT IN ('REJECTED','RETURNED','CANCELLED','EXPIRED') OR NEW.lapsed_at IS NULL
      OR (to_jsonb(NEW)-ARRAY['status','version_no','lapsed_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version_no','lapsed_at']) THEN
      RAISE EXCEPTION 'Only a request the checker ended without approval can lapse' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status<>'POSTED' OR NEW.void_txid IS DISTINCT FROM txid_current() OR NEW.lapsed_at IS NOT NULL
    OR request_status NOT IN ('PENDING','IN_REVIEW','APPROVED') THEN
    RAISE EXCEPTION 'A void posts only in its approved activation transaction' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_order_voids_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_order_voids
  FOR EACH ROW EXECUTE FUNCTION guard_sales_order_void();
CREATE TRIGGER sales_order_voids_no_truncate BEFORE TRUNCATE ON sales_order_voids
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- At commit, a POSTED void must be complete and reconciled: approved request for this subject,
-- order VOID, invoice REVERSED, receivable nets to zero with exactly the compensating entries,
-- the drawer refund equals what was paid, and stock came back through one REVERSAL posting of
-- the sale's own issue.
CREATE FUNCTION check_sales_order_void() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE inv record; ar record; cash record; stock record; paid numeric;
BEGIN
  IF NEW.status<>'POSTED' THEN RETURN NULL; END IF;
  SELECT original_amount,status INTO inv FROM sales_invoices WHERE company_id=NEW.company_id AND id=NEW.sales_invoice_id;
  SELECT coalesce(sum(amount),0) INTO paid FROM payment_allocations
    WHERE company_id=NEW.company_id AND sales_invoice_id=NEW.sales_invoice_id;
  SELECT count(*) FILTER (WHERE entry_type='INVOICE_VOID' AND amount_delta=-inv.original_amount) AS reversal,
         count(*) FILTER (WHERE entry_type='VOID_REFUND' AND amount_delta=NEW.refund_amount) AS refund,
         count(*) AS n INTO ar FROM receivable_ledger
    WHERE company_id=NEW.company_id AND posting_id=NEW.receivable_posting_id AND sales_invoice_id=NEW.sales_invoice_id;
  SELECT count(*) AS n,coalesce(sum(amount_delta),0) AS amount,
         bool_and(cash_session_id=NEW.refund_cash_session_id AND movement_type='SALES_VOID_REFUND'
           AND reference_type='sales_order_void' AND reference_id=NEW.id) AS bound INTO cash
    FROM cash_movements WHERE company_id=NEW.company_id AND posting_id=NEW.cash_posting_id;
  SELECT p.posting_type,p.reversal_of_id,p.reference_id INTO stock FROM inventory_postings p
    WHERE p.company_id=NEW.company_id AND p.id=NEW.inventory_posting_id;
  IF NOT EXISTS(SELECT 1 FROM approval_requests r WHERE r.company_id=NEW.company_id AND r.id=NEW.approval_request_id
       AND r.status='APPROVED' AND r.subject_type='sales.order_void' AND r.subject_id=NEW.id AND r.action_code='sales.order.void')
    OR NOT EXISTS(SELECT 1 FROM sales_orders o WHERE o.company_id=NEW.company_id AND o.id=NEW.sales_order_id AND o.status='VOID')
    OR inv.status IS DISTINCT FROM 'REVERSED'
    OR paid<>NEW.refund_amount
    OR (SELECT coalesce(sum(amount_delta),0) FROM receivable_ledger WHERE company_id=NEW.company_id AND sales_invoice_id=NEW.sales_invoice_id)<>0
    OR ar.reversal<>1 OR ar.refund<>(CASE WHEN NEW.refund_amount>0 THEN 1 ELSE 0 END)
    OR ar.n<>ar.reversal+ar.refund
    OR (NEW.refund_amount>0 AND (cash.n<1 OR cash.amount<>-NEW.refund_amount OR NOT cash.bound))
    OR stock.posting_type IS DISTINCT FROM 'REVERSAL' OR stock.reference_id IS DISTINCT FROM NEW.id
    OR stock.reversal_of_id IS DISTINCT FROM (SELECT inventory_posting_id FROM sales_order_postings
         WHERE company_id=NEW.company_id AND sales_order_id=NEW.sales_order_id AND sales_invoice_id=NEW.sales_invoice_id)
  THEN RAISE EXCEPTION 'Posted void requires approval, VOID order, REVERSED invoice and reconciled stock, receivable and cash' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER sales_order_voids_complete AFTER UPDATE ON sales_order_voids
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_sales_order_void();

-- Invoice POSTED -> REVERSED only with this transaction's posted void; only the status, version and
-- cancellation stamp may change. A REVERSED invoice is final.
CREATE FUNCTION guard_sales_invoice_void() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE voided sales_order_voids%ROWTYPE;
BEGIN
  IF OLD.status='REVERSED' THEN RAISE EXCEPTION 'Reversed invoice is final' USING ERRCODE='23514'; END IF;
  IF NEW.status='REVERSED' THEN
    SELECT * INTO voided FROM sales_order_voids WHERE company_id=NEW.company_id AND sales_invoice_id=NEW.id AND status='POSTED';
    IF OLD.status<>'POSTED' OR voided.id IS NULL OR voided.void_txid<>txid_current()
      OR NEW.cancelled_at IS DISTINCT FROM voided.posted_at OR NEW.cancelled_by IS DISTINCT FROM voided.posted_by
      OR NEW.cancel_reason_code_id IS DISTINCT FROM voided.reason_code_id OR NEW.updated_by IS DISTINCT FROM voided.posted_by
      OR NEW.version_no<>OLD.version_no+1
      OR (to_jsonb(NEW)-ARRAY['status','version_no','updated_at','updated_by','cancelled_at','cancelled_by','cancel_reason_code_id'])
         IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version_no','updated_at','updated_by','cancelled_at','cancelled_by','cancel_reason_code_id'])
    THEN RAISE EXCEPTION 'Invoice reversal requires its posted void witness' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_invoices_void_guard BEFORE UPDATE ON sales_invoices
  FOR EACH ROW EXECUTE FUNCTION guard_sales_invoice_void();

-- Sales header guard: identical to 000066 plus one branch, POSTED -> VOID with the void witness.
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
      OR NEW.fulfillment_type<>'PICKUP' OR NEW.settlement_intent IS DISTINCT FROM 'CASH'
      OR NEW.customer_id IS NULL OR NEW.payment_status<>'NOT_STARTED' OR NEW.fee_total<>0
      OR EXISTS(SELECT 1 FROM stock_reservations WHERE company_id=NEW.company_id AND sales_order_id=NEW.id AND status IN('ACTIVE','PARTIAL'))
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
        OR NEW.settlement_intent IS DISTINCT FROM 'CASH'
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
