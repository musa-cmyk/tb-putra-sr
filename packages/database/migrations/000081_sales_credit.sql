-- CRD-01b (Owner decisions 2026-11-22: CR-01 tempo per pelanggan, CR-02 lewat batas perlu
-- persetujuan Pemeriksa, CR-03 faktur telat > 7 hari memblokir kredit baru kecuali pengecualian
-- Pemeriksa). BR-03.08 exposure, BR-03.09 over-limit blocked unless an approved override,
-- BR-03.10 overdue policy (BLOCK, grace 7 days), BR-03.11 override carries amount, expiry,
-- approver, reason and customer/branch scope, BR-05.05 credit gate, BR-05.06 due date =
-- invoice date + term snapshotted at POST. Workflow 03-B §7/§8: the limit is re-checked at
-- finalisation so two parallel sales cannot use the same limit.
-- Additive only: one catalog permission (no grant), the canonical exposure function, the override
-- witness, the credit-posting witness, their guards and the sales header guard extended so a
-- CREDIT pickup can be confirmed and posted only with these witnesses.
INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000930','sales.order.credit_override','sales.order','credit_override','Ajukan pengecualian kredit pelanggan (wajib disetujui pemeriksa)',true)
ON CONFLICT(code) DO NOTHING;

-- Canonical exposure of one customer (BR-03.08): receivable balance now, optionally without one
-- invoice, plus invoices still unpaid more than p_grace days after their due date (Jakarta day).
CREATE FUNCTION customer_credit_exposure(p_company uuid, p_customer uuid, p_exclude_invoice uuid, p_grace integer)
RETURNS TABLE(outstanding numeric, overdue_invoices integer, overdue_amount numeric)
LANGUAGE sql VOLATILE AS $$
  WITH balances AS (
    SELECT r.sales_invoice_id,sum(r.amount_delta) balance FROM receivable_ledger r
    WHERE r.company_id=p_company AND r.customer_id=p_customer
      AND r.sales_invoice_id IS DISTINCT FROM p_exclude_invoice
    GROUP BY r.sales_invoice_id),
  late AS (
    SELECT b.balance FROM balances b JOIN sales_invoices i ON i.company_id=p_company AND i.id=b.sales_invoice_id
    WHERE b.balance>0 AND i.status IN ('POSTED','LOCKED')
      AND i.due_date < (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')::date - p_grace)
  SELECT coalesce((SELECT sum(balance) FROM balances),0)::numeric(19,2),
    (SELECT count(*) FROM late)::integer,
    coalesce((SELECT sum(balance) FROM late),0)::numeric(19,2)
$$;

CREATE TABLE sales_credit_overrides (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  sales_order_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  counter_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  credit_profile_id uuid NOT NULL,
  status varchar(16) NOT NULL CHECK(status IN ('REQUESTED','APPROVED','USED','LAPSED')),
  version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  order_version integer NOT NULL CHECK(order_version>0),
  amount_limit numeric(19,2) NOT NULL CHECK(amount_limit>0),
  exposure_at_request numeric(19,2) NOT NULL,
  credit_limit_at_request numeric(19,2) NOT NULL CHECK(credit_limit_at_request>0),
  overdue_invoices_at_request integer NOT NULL CHECK(overdue_invoices_at_request>=0),
  reasons text[] NOT NULL CHECK(cardinality(reasons)>0 AND reasons <@ ARRAY['OVER_LIMIT','OVERDUE']::text[]),
  reason_code_id uuid NOT NULL,
  note varchar(500) CHECK(note IS NULL OR length(btrim(note))>0),
  requested_by uuid NOT NULL,
  requested_session_id uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  approval_request_id uuid,
  approved_at timestamptz,
  approved_by uuid,
  expires_at timestamptz,
  used_txid bigint,
  used_at timestamptz,
  lapsed_at timestamptz,
  snapshot_json jsonb NOT NULL CHECK(jsonb_typeof(snapshot_json)='object'),
  snapshot_hash char(64) NOT NULL CHECK(snapshot_hash ~ '^[a-f0-9]{64}$'),
  UNIQUE(company_id,id),
  CHECK(status NOT IN ('APPROVED','USED') OR (approval_request_id IS NOT NULL AND approved_at IS NOT NULL
    AND approved_by IS NOT NULL AND expires_at>approved_at)),
  CHECK(status<>'USED' OR (used_txid IS NOT NULL AND used_at IS NOT NULL AND used_at<expires_at)),
  CHECK(status<>'LAPSED' OR lapsed_at IS NOT NULL),
  FOREIGN KEY(company_id,sales_order_id) REFERENCES sales_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,credit_profile_id) REFERENCES customer_credit_profiles(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,reason_code_id) REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,requested_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,approved_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id) ON DELETE RESTRICT
);
-- One open, approved or used override per sale; an ended or expired one lapses first.
CREATE UNIQUE INDEX sales_credit_overrides_live_uq ON sales_credit_overrides(company_id,sales_order_id)
  WHERE status IN ('REQUESTED','APPROVED','USED');
CREATE INDEX sales_credit_overrides_approval_idx ON sales_credit_overrides(company_id,approval_request_id);
CREATE INDEX sales_credit_overrides_customer_idx ON sales_credit_overrides(company_id,customer_id,status);

-- Request facts never change. REQUESTED binds its approval once; REQUESTED -> APPROVED only in the
-- approving transaction; APPROVED -> USED only in the posting transaction before it expires;
-- REQUESTED -> LAPSED after the checker ended it without approval; APPROVED -> LAPSED once expired
-- or the sale changed. USED and LAPSED rows are final.
CREATE FUNCTION guard_sales_credit_override() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE request_status text; order_row record;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Credit override history is preserved' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'REQUESTED' OR NEW.version_no<>1 OR NEW.approval_request_id IS NOT NULL
      OR NEW.approved_at IS NOT NULL OR NEW.approved_by IS NOT NULL OR NEW.expires_at IS NOT NULL
      OR NEW.used_txid IS NOT NULL OR NEW.used_at IS NOT NULL OR NEW.lapsed_at IS NOT NULL THEN
      RAISE EXCEPTION 'A credit override starts as an unbound request' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status NOT IN ('REQUESTED','APPROVED')
    OR (NEW.id,NEW.company_id,NEW.sales_order_id,NEW.branch_id,NEW.counter_id,NEW.customer_id,NEW.credit_profile_id,
        NEW.order_version,NEW.amount_limit,NEW.exposure_at_request,NEW.credit_limit_at_request,
        NEW.overdue_invoices_at_request,NEW.reasons,NEW.reason_code_id,NEW.note,NEW.requested_by,
        NEW.requested_session_id,NEW.requested_at,NEW.snapshot_json,NEW.snapshot_hash)
       IS DISTINCT FROM
       (OLD.id,OLD.company_id,OLD.sales_order_id,OLD.branch_id,OLD.counter_id,OLD.customer_id,OLD.credit_profile_id,
        OLD.order_version,OLD.amount_limit,OLD.exposure_at_request,OLD.credit_limit_at_request,
        OLD.overdue_invoices_at_request,OLD.reasons,OLD.reason_code_id,OLD.note,OLD.requested_by,
        OLD.requested_session_id,OLD.requested_at,OLD.snapshot_json,OLD.snapshot_hash) THEN
    RAISE EXCEPTION 'Credit override request is immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.status='REQUESTED' AND NEW.status='REQUESTED' THEN
    IF OLD.approval_request_id IS NOT NULL OR NEW.approval_request_id IS NULL OR NEW.version_no<>OLD.version_no
      OR (to_jsonb(NEW)-'approval_request_id') IS DISTINCT FROM (to_jsonb(OLD)-'approval_request_id') THEN
      RAISE EXCEPTION 'A credit override binds its approval request exactly once' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.version_no<>OLD.version_no+1 OR OLD.approval_request_id IS NULL
    OR NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id THEN
    RAISE EXCEPTION 'Credit override outcome must keep its approval request and advance the version' USING ERRCODE='23514';
  END IF;
  SELECT status INTO request_status FROM approval_requests WHERE company_id=NEW.company_id AND id=NEW.approval_request_id;
  IF OLD.status='REQUESTED' AND NEW.status='APPROVED' THEN
    IF request_status NOT IN ('PENDING','IN_REVIEW','APPROVED') OR NEW.approved_at IS NULL OR NEW.approved_by IS NULL
      OR NEW.expires_at IS NULL OR NEW.approved_by=NEW.requested_by
      OR (to_jsonb(NEW)-ARRAY['status','version_no','approved_at','approved_by','expires_at'])
         IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version_no','approved_at','approved_by','expires_at']) THEN
      RAISE EXCEPTION 'A credit override is approved only by an independent checker' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status='APPROVED' AND NEW.status='USED' THEN
    IF NEW.used_txid IS DISTINCT FROM txid_current() OR NEW.used_at IS NULL OR NEW.used_at>=OLD.expires_at
      OR (to_jsonb(NEW)-ARRAY['status','version_no','used_txid','used_at'])
         IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version_no','used_txid','used_at']) THEN
      RAISE EXCEPTION 'A credit override is used once, in the posting transaction, before it expires' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status='LAPSED' THEN
    SELECT status,version_no INTO order_row FROM sales_orders WHERE company_id=NEW.company_id AND id=NEW.sales_order_id;
    IF NEW.lapsed_at IS NULL
      OR (to_jsonb(NEW)-ARRAY['status','version_no','lapsed_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version_no','lapsed_at'])
      OR (OLD.status='REQUESTED' AND request_status NOT IN ('REJECTED','RETURNED','CANCELLED','EXPIRED'))
      OR (OLD.status='APPROVED' AND OLD.expires_at>clock_timestamp()
          AND order_row.version_no=OLD.order_version AND order_row.status IN ('CONFIRMED','APPROVED')) THEN
      RAISE EXCEPTION 'Only an ended, expired or outdated credit override can lapse' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Credit override transition is not allowed' USING ERRCODE='23514';
END $$;
CREATE TRIGGER sales_credit_overrides_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_credit_overrides
  FOR EACH ROW EXECUTE FUNCTION guard_sales_credit_override();
CREATE TRIGGER sales_credit_overrides_no_truncate BEFORE TRUNCATE ON sales_credit_overrides
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- At commit, an APPROVED override is backed by this subject's APPROVED F0-B request.
CREATE FUNCTION check_sales_credit_override() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status<>'APPROVED' OR OLD.status<>'REQUESTED' THEN RETURN NULL; END IF;
  IF NOT EXISTS(SELECT 1 FROM approval_requests r WHERE r.company_id=NEW.company_id AND r.id=NEW.approval_request_id
      AND r.status='APPROVED' AND r.subject_type='sales.credit_override' AND r.subject_id=NEW.id
      AND r.action_code='sales.order.credit_override') THEN
    RAISE EXCEPTION 'Approved credit override requires its approved request' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER sales_credit_overrides_approved AFTER UPDATE ON sales_credit_overrides
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_sales_credit_override();

-- Credit-posting witness: the credit facts the sale was posted under, written in the posting
-- transaction. Immutable.
CREATE TABLE sales_credit_postings (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  sales_order_id uuid NOT NULL,
  sales_invoice_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  credit_profile_id uuid NOT NULL,
  profile_version integer NOT NULL CHECK(profile_version>0),
  credit_limit numeric(19,2) NOT NULL CHECK(credit_limit>0),
  payment_term_days integer NOT NULL CHECK(payment_term_days BETWEEN 1 AND 365),
  exposure_before numeric(19,2) NOT NULL,
  grand_total numeric(19,2) NOT NULL CHECK(grand_total>0),
  overdue_invoices integer NOT NULL CHECK(overdue_invoices>=0),
  override_id uuid,
  invoice_date date NOT NULL,
  due_date date NOT NULL,
  actor_id uuid NOT NULL,
  posted_at timestamptz NOT NULL,
  posting_txid bigint NOT NULL DEFAULT txid_current(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,id), UNIQUE(company_id,sales_order_id), UNIQUE(company_id,sales_invoice_id),
  UNIQUE(company_id,override_id),
  CHECK(due_date=invoice_date+payment_term_days),
  CHECK(override_id IS NOT NULL OR (exposure_before+grand_total<=credit_limit AND overdue_invoices=0)),
  FOREIGN KEY(company_id,sales_order_id) REFERENCES sales_orders(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,sales_invoice_id) REFERENCES sales_invoices(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,credit_profile_id) REFERENCES customer_credit_profiles(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,override_id) REFERENCES sales_credit_overrides(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,actor_id) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX sales_credit_postings_customer_idx ON sales_credit_postings(company_id,customer_id,due_date);
CREATE TRIGGER sales_credit_postings_immutable BEFORE UPDATE OR DELETE ON sales_credit_postings
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER sales_credit_postings_no_truncate BEFORE TRUNCATE ON sales_credit_postings
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- At commit the credit sale must reconcile: POSTED CREDIT pickup with its posting witness, the
-- invoice and its receivable entry due exactly term days after the invoice date, the profile still
-- active at the version used, and the limit and overdue policy hold on the ledger as it is now —
-- or a used override covers exactly this sale and the exposure did not grow since it was approved.
CREATE FUNCTION check_sales_credit_posting() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e record; o record;
BEGIN
  SELECT * INTO e FROM customer_credit_exposure(NEW.company_id,NEW.customer_id,NEW.sales_invoice_id,7);
  -- Always assigned (all NULL without an override) so the checks below can read it.
  SELECT * INTO o FROM sales_credit_overrides WHERE company_id=NEW.company_id AND id=NEW.override_id;
  IF NOT EXISTS(SELECT 1 FROM sales_orders s WHERE s.company_id=NEW.company_id AND s.id=NEW.sales_order_id
       AND s.status='POSTED' AND s.settlement_intent='CREDIT' AND s.fulfillment_type='PICKUP'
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
CREATE CONSTRAINT TRIGGER sales_credit_postings_complete AFTER INSERT ON sales_credit_postings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_sales_credit_posting();

-- Sales header guard: identical to 000077 except the settlement rule. A CREDIT pickup confirms only
-- with the active profile bound in its confirmation witness, and posts only with this
-- transaction's credit-posting witness.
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
      OR NEW.fulfillment_type<>'PICKUP' OR coalesce(NEW.settlement_intent,'') NOT IN ('CASH','CREDIT')
      OR (NEW.settlement_intent='CREDIT' AND NOT EXISTS(SELECT 1 FROM sales_credit_postings k
        WHERE k.company_id=NEW.company_id AND k.sales_order_id=NEW.id AND k.sales_invoice_id=posting.sales_invoice_id
          AND k.posting_txid=txid_current() AND k.posted_at=posting.posted_at))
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
        OR coalesce(NEW.settlement_intent,'') NOT IN ('CASH','CREDIT')
        OR (NEW.settlement_intent='CREDIT' AND (NEW.fulfillment_type<>'PICKUP' OR NEW.customer_id IS NULL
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
