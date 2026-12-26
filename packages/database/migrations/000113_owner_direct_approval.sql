-- OWNER-DIRECT-01 (Owner decision 2026-12-26, 00-governance/OWNER_DIRECT_APPROVAL_2026-12-26.md):
-- the store Owner may put their own request into effect without the Pemeriksa, with a written reason.
-- Everybody else keeps the independent checker. The decision still goes through the F0-B approval
-- request, its audit row and its event; this migration only lets the database accept a decision that
-- is marked owner_direct, and refuses that mark to anyone without the permission.

INSERT INTO permissions (id,code,module,action,description,sensitive,created_by,updated_by)
VALUES ('e1000000-0000-4000-8000-000000011301','approval.owner.direct','approval.owner','direct',
  'Store Owner only: put one''s own approval request into effect with a written reason',true,NULL,NULL)
ON CONFLICT (code) DO NOTHING;
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM permissions WHERE code='approval.owner.direct'
    AND (module IS DISTINCT FROM 'approval.owner' OR action IS DISTINCT FROM 'direct' OR sensitive IS DISTINCT FROM true)) THEN
    RAISE EXCEPTION 'Owner direct permission catalog definition mismatch' USING ERRCODE='23514';
  END IF;
END $$;

-- Current ALLOW through an active role, and no DENY (F0-A: an explicit DENY always wins).
CREATE FUNCTION holds_owner_direct(company uuid, account uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE(bool_or(rp.effect='ALLOW') AND NOT bool_or(rp.effect='DENY'),false)
  FROM user_roles ur
  JOIN roles r ON r.company_id=ur.company_id AND r.id=ur.role_id AND r.active AND r.deleted_at IS NULL
  JOIN role_permissions rp ON rp.company_id=r.company_id AND rp.role_id=r.id
  JOIN permissions p ON p.id=rp.permission_id AND p.code='approval.owner.direct'
  WHERE ur.company_id=company AND ur.user_id=account
    AND ur.effective_from<=clock_timestamp() AND (ur.effective_to IS NULL OR ur.effective_to>clock_timestamp())
$$;

ALTER TABLE approval_actions ADD COLUMN owner_direct boolean NOT NULL DEFAULT false;
ALTER TABLE approval_actions ADD CONSTRAINT approval_actions_owner_direct_ck
  CHECK (NOT owner_direct OR (action='APPROVE' AND NULLIF(btrim(comment),'') IS NOT NULL));

CREATE FUNCTION guard_owner_direct_action() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.owner_direct AND NOT (
    EXISTS(SELECT 1 FROM approval_requests r WHERE r.company_id=NEW.company_id
      AND r.id=NEW.approval_request_id AND r.requested_by=NEW.actor_id)
    AND holds_owner_direct(NEW.company_id,NEW.actor_id)
  ) THEN
    RAISE EXCEPTION 'Owner direct approval belongs to the Owner''s own request' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER approval_actions_owner_direct BEFORE INSERT ON approval_actions
  FOR EACH ROW EXECUTE FUNCTION guard_owner_direct_action();

-- Proof used by the domain guards below: this person decided this request as the Owner.
CREATE FUNCTION owner_direct_decided(company uuid, request uuid, account uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS(SELECT 1 FROM approval_actions a WHERE a.company_id=company
    AND a.approval_request_id=request AND a.actor_id=account AND a.owner_direct)
$$;

-- The domain guards compared maker and checker themselves. Only that comparison changes.
DO $$
DECLARE
  item record;
  source text;
  fixed text;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('pricing_lineage_guard()','a.actor_id<>r.requested_by','(a.actor_id<>r.requested_by OR a.owner_direct)'),
    ('guard_sales_manual_limit()','a.actor_id<>r.requested_by','(a.actor_id<>r.requested_by OR a.owner_direct)'),
    ('guard_sales_reservation_policy()','a.actor_id<>r.requested_by','(a.actor_id<>r.requested_by OR a.owner_direct)'),
    ('guard_sales_runtime_activation()','a.actor_id<>r.requested_by','(a.actor_id<>r.requested_by OR a.owner_direct)'),
    ('guard_sales_manual_price_evidence()','a.actor_id<>proposal.created_by','(a.actor_id<>proposal.created_by OR a.owner_direct)'),
    ('check_cash_session_closing()','a.actor_id<>q.requested_by AND a.actor_id<>s.cashier_id','(a.owner_direct OR (a.actor_id<>q.requested_by AND a.actor_id<>s.cashier_id))'),
    ('guard_sales_order_approval_history()','NEW.actor_id=a.maker_id','(NEW.actor_id=a.maker_id AND NOT owner_direct_decided(NEW.company_id,r.id,NEW.actor_id))'),
    ('guard_sales_credit_override()','NEW.approved_by=NEW.requested_by','(NEW.approved_by=NEW.requested_by AND NOT owner_direct_decided(NEW.company_id,NEW.approval_request_id,NEW.approved_by))'),
    ('guard_sales_return_write()','NEW.approved_by=OLD.created_by','(NEW.approved_by=OLD.created_by AND NOT owner_direct_decided(NEW.company_id,NEW.approval_request_id,NEW.approved_by))')
  ) AS t(target,old_text,new_text) LOOP
    source := pg_get_functiondef(item.target::regprocedure);
    fixed := replace(source,item.old_text,item.new_text);
    IF fixed=source THEN
      RAISE EXCEPTION 'OWNER-DIRECT-01: unexpected source for %', item.target;
    END IF;
    EXECUTE fixed;
  END LOOP;
END $$;

-- Three tables held the comparison in a CHECK, which cannot look at the decision. For returns the
-- guard above already enforces it; the other two get a trigger with the same rule.
ALTER TABLE sales_returns DROP CONSTRAINT sales_returns_check;
ALTER TABLE sales_returns ADD CONSTRAINT sales_returns_approval_ck
  CHECK (status<>'APPROVED' OR (approved_at IS NOT NULL AND approved_by IS NOT NULL));

ALTER TABLE migration_batches DROP CONSTRAINT migration_batches_check1;
ALTER TABLE migration_batches ADD CONSTRAINT migration_batches_approval_ck
  CHECK (status NOT IN ('APPROVED','COMMITTING','COMMITTED','RECONCILING','RECONCILED')
    OR (approved_by IS NOT NULL AND approved_snapshot_json IS NOT NULL AND approval_request_id IS NOT NULL));
CREATE FUNCTION guard_migration_batch_checker() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.approved_by=NEW.created_by
    AND NOT owner_direct_decided(NEW.company_id,NEW.approval_request_id,NEW.approved_by) THEN
    RAISE EXCEPTION 'An import is approved only by an independent checker' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER migration_batches_checker BEFORE INSERT OR UPDATE ON migration_batches
  FOR EACH ROW WHEN (NEW.approved_by IS NOT NULL) EXECUTE FUNCTION guard_migration_batch_checker();

-- RFD-01: a refund transfer is paid by someone other than its requester. The Owner may do both.
ALTER TABLE sales_return_refund_transfers DROP CONSTRAINT sales_return_refund_transfers_check2;
CREATE FUNCTION guard_refund_transfer_payer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.paid_by=NEW.requested_by AND NOT holds_owner_direct(NEW.company_id,NEW.paid_by) THEN
    RAISE EXCEPTION 'A refund transfer is paid by someone other than its requester' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_return_refund_transfers_payer BEFORE INSERT OR UPDATE OF paid_by ON sales_return_refund_transfers
  FOR EACH ROW WHEN (NEW.paid_by IS NOT NULL) EXECUTE FUNCTION guard_refund_transfer_payer();
