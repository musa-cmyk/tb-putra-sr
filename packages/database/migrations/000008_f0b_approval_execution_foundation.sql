ALTER TABLE approval_policies
  ADD COLUMN expires_after_minutes integer,
  ADD CONSTRAINT approval_policies_expiry_minutes_ck CHECK (
    expires_after_minutes IS NULL OR expires_after_minutes > 0
  );

CREATE OR REPLACE FUNCTION enforce_approval_policy_no_overlap() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  has_overlap boolean;
  scope_key text;
BEGIN
  scope_key := COALESCE(NEW.scope_id::text, 'GLOBAL');
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'approval-policy:' || NEW.company_id::text || ':' || NEW.module || ':' ||
    NEW.action_code || ':' || NEW.scope_type || ':' || scope_key,
    0
  ));

  IF NOT NEW.active OR NEW.deleted_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS(
    SELECT 1
    FROM approval_policies policy
    WHERE policy.company_id = NEW.company_id
      AND policy.module = NEW.module
      AND policy.action_code = NEW.action_code
      AND policy.scope_type = NEW.scope_type
      AND policy.scope_id IS NOT DISTINCT FROM NEW.scope_id
      AND policy.active = true
      AND policy.deleted_at IS NULL
      AND policy.id <> NEW.id
      AND tstzrange(policy.effective_from, policy.effective_to, '[)')
        && tstzrange(NEW.effective_from, NEW.effective_to, '[)')
  ) INTO has_overlap;

  IF has_overlap THEN
    RAISE EXCEPTION 'approval policy effective intervals must not overlap'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER approval_policies_no_overlap
BEFORE INSERT OR UPDATE OF company_id, module, action_code, scope_type, scope_id,
  effective_from, effective_to, active, deleted_at
ON approval_policies
FOR EACH ROW EXECUTE FUNCTION enforce_approval_policy_no_overlap();

CREATE TABLE approval_requests (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  document_no varchar(64) NOT NULL,
  status varchar(32) NOT NULL DEFAULT 'PENDING',
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  posted_at timestamptz,
  posted_by uuid,
  approval_policy_id uuid NOT NULL,
  approval_policy_version_no integer NOT NULL CHECK (approval_policy_version_no > 0),
  policy_snapshot_json jsonb NOT NULL,
  subject_type varchar(48) NOT NULL,
  subject_id uuid NOT NULL,
  subject_version_no integer CHECK (subject_version_no IS NULL OR subject_version_no > 0),
  action_code varchar(64) NOT NULL,
  scope_type varchar(16) NOT NULL,
  scope_id uuid NOT NULL,
  proposed_payload_json jsonb NOT NULL,
  payload_schema_version integer NOT NULL CHECK (payload_schema_version > 0),
  payload_hash char(64) NOT NULL,
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  current_step_no integer NOT NULL DEFAULT 1 CHECK (current_step_no > 0),
  current_approver_role_id uuid,
  step_started_at timestamptz NOT NULL,
  sla_due_at timestamptz,
  expires_at timestamptz,
  decision_at timestamptz,
  reason_code_id uuid,
  note text,
  supersedes_approval_request_id uuid,
  correlation_id uuid NOT NULL,
  CONSTRAINT approval_requests_company_id_id_uq UNIQUE (company_id, id),
  CONSTRAINT approval_requests_document_no_uq UNIQUE (company_id, document_no),
  CONSTRAINT approval_requests_policy_fk FOREIGN KEY (company_id, approval_policy_id)
    REFERENCES approval_policies(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT approval_requests_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT approval_requests_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT approval_requests_posted_by_fk FOREIGN KEY (company_id, posted_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT approval_requests_requested_by_fk FOREIGN KEY (company_id, requested_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT approval_requests_current_role_fk FOREIGN KEY (company_id, current_approver_role_id)
    REFERENCES roles(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT approval_requests_reason_fk FOREIGN KEY (company_id, reason_code_id)
    REFERENCES reason_codes(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT approval_requests_supersedes_fk FOREIGN KEY (company_id, supersedes_approval_request_id)
    REFERENCES approval_requests(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT approval_requests_status_ck CHECK (
    status IN ('PENDING', 'IN_REVIEW', 'APPROVED', 'REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED')
  ),
  CONSTRAINT approval_requests_scope_type_ck CHECK (
    scope_type IN ('COMPANY', 'BRANCH', 'WAREHOUSE', 'COUNTER')
  ),
  CONSTRAINT approval_requests_payload_hash_ck CHECK (
    payload_hash ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT approval_requests_status_timestamps_ck CHECK (
    (
      status IN ('PENDING', 'IN_REVIEW')
      AND decision_at IS NULL
      AND current_approver_role_id IS NOT NULL
    ) OR (
      status IN ('APPROVED', 'REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED')
      AND decision_at IS NOT NULL
      AND current_approver_role_id IS NULL
    )
  ),
  CONSTRAINT approval_requests_posting_fields_ck CHECK (
    posted_at IS NULL AND posted_by IS NULL
  ),
  CONSTRAINT approval_requests_request_times_ck CHECK (
    step_started_at >= requested_at
    AND (sla_due_at IS NULL OR sla_due_at >= step_started_at)
    AND (expires_at IS NULL OR expires_at > requested_at)
    AND (decision_at IS NULL OR decision_at >= requested_at)
  ),
  CONSTRAINT approval_requests_supersedes_self_ck CHECK (
    supersedes_approval_request_id IS NULL OR supersedes_approval_request_id <> id
  )
);

CREATE UNIQUE INDEX approval_requests_open_subject_action_uq
  ON approval_requests (company_id, subject_type, subject_id, action_code)
  WHERE status IN ('PENDING', 'IN_REVIEW');
CREATE INDEX approval_requests_inbox_idx
  ON approval_requests (company_id, status, current_approver_role_id, requested_at, id);
CREATE INDEX approval_requests_requester_idx
  ON approval_requests (company_id, requested_by, requested_at, id);
CREATE INDEX approval_requests_subject_idx
  ON approval_requests (company_id, subject_type, subject_id, action_code);
CREATE INDEX approval_requests_policy_idx
  ON approval_requests (company_id, approval_policy_id, approval_policy_version_no);
CREATE INDEX approval_requests_due_expiry_idx
  ON approval_requests (expires_at, id)
  WHERE status IN ('PENDING', 'IN_REVIEW') AND expires_at IS NOT NULL;

CREATE OR REPLACE FUNCTION enforce_approval_scope_company() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  scope_exists boolean;
BEGIN
  IF NEW.scope_id IS NULL THEN
    RETURN NEW;
  END IF;

  CASE NEW.scope_type
    WHEN 'COMPANY' THEN
      scope_exists := NEW.scope_id = NEW.company_id AND EXISTS(
        SELECT 1 FROM companies WHERE id = NEW.company_id
      );
    WHEN 'BRANCH' THEN
      SELECT EXISTS(
        SELECT 1 FROM branches WHERE company_id = NEW.company_id AND id = NEW.scope_id
      ) INTO scope_exists;
    WHEN 'WAREHOUSE' THEN
      SELECT EXISTS(
        SELECT 1 FROM warehouses WHERE company_id = NEW.company_id AND id = NEW.scope_id
      ) INTO scope_exists;
    WHEN 'COUNTER' THEN
      SELECT EXISTS(
        SELECT 1 FROM counters WHERE company_id = NEW.company_id AND id = NEW.scope_id
      ) INTO scope_exists;
    ELSE
      scope_exists := false;
  END CASE;

  IF NOT scope_exists THEN
    RAISE EXCEPTION 'approval scope must belong to the same company'
      USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER approval_policies_same_company_scope
BEFORE INSERT OR UPDATE OF company_id, scope_type, scope_id
ON approval_policies
FOR EACH ROW EXECUTE FUNCTION enforce_approval_scope_company();

CREATE TRIGGER approval_requests_same_company_scope
BEFORE INSERT OR UPDATE OF company_id, scope_type, scope_id
ON approval_requests
FOR EACH ROW EXECUTE FUNCTION enforce_approval_scope_company();

CREATE OR REPLACE FUNCTION enforce_approval_request_immutability() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'approval_requests cannot be deleted';
  END IF;

  IF OLD.status IN ('APPROVED', 'REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED') THEN
    RAISE EXCEPTION 'terminal approval_requests are immutable';
  END IF;

  IF NEW.version_no <> OLD.version_no + 1 THEN
    RAISE EXCEPTION 'approval_requests version_no must increment by one'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.company_id IS DISTINCT FROM OLD.company_id
    OR NEW.document_no IS DISTINCT FROM OLD.document_no
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR NEW.posted_at IS DISTINCT FROM OLD.posted_at
    OR NEW.posted_by IS DISTINCT FROM OLD.posted_by
    OR NEW.approval_policy_id IS DISTINCT FROM OLD.approval_policy_id
    OR NEW.approval_policy_version_no IS DISTINCT FROM OLD.approval_policy_version_no
    OR NEW.policy_snapshot_json IS DISTINCT FROM OLD.policy_snapshot_json
    OR NEW.subject_type IS DISTINCT FROM OLD.subject_type
    OR NEW.subject_id IS DISTINCT FROM OLD.subject_id
    OR NEW.subject_version_no IS DISTINCT FROM OLD.subject_version_no
    OR NEW.action_code IS DISTINCT FROM OLD.action_code
    OR NEW.scope_type IS DISTINCT FROM OLD.scope_type
    OR NEW.scope_id IS DISTINCT FROM OLD.scope_id
    OR NEW.proposed_payload_json IS DISTINCT FROM OLD.proposed_payload_json
    OR NEW.payload_schema_version IS DISTINCT FROM OLD.payload_schema_version
    OR NEW.payload_hash IS DISTINCT FROM OLD.payload_hash
    OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
    OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
    OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
    OR NEW.supersedes_approval_request_id IS DISTINCT FROM OLD.supersedes_approval_request_id
    OR NEW.correlation_id IS DISTINCT FROM OLD.correlation_id
  THEN
    RAISE EXCEPTION 'approval_requests policy, proposal, subject, scope, and identity fields are immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER approval_requests_immutable_contract
BEFORE UPDATE OR DELETE ON approval_requests
FOR EACH ROW EXECUTE FUNCTION enforce_approval_request_immutability();

CREATE TABLE approval_actions (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  approval_request_id uuid NOT NULL,
  step_no integer NOT NULL CHECK (step_no > 0),
  actor_id uuid NOT NULL,
  actor_role_id uuid NOT NULL,
  action varchar(16) NOT NULL,
  comment text,
  scope_type varchar(16) NOT NULL,
  scope_id uuid NOT NULL,
  request_version_before integer NOT NULL CHECK (request_version_before > 0),
  request_version_after integer NOT NULL,
  correlation_id uuid NOT NULL,
  CONSTRAINT approval_actions_request_fk FOREIGN KEY (company_id, approval_request_id)
    REFERENCES approval_requests(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT approval_actions_actor_fk FOREIGN KEY (company_id, actor_id)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT approval_actions_actor_role_fk FOREIGN KEY (company_id, actor_role_id)
    REFERENCES roles(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT approval_actions_actor_step_uq UNIQUE (
    company_id, approval_request_id, step_no, actor_id
  ),
  CONSTRAINT approval_actions_action_ck CHECK (
    action IN ('APPROVE', 'REJECT', 'RETURN', 'CANCEL')
  ),
  CONSTRAINT approval_actions_comment_ck CHECK (
    action NOT IN ('REJECT', 'RETURN') OR nullif(btrim(comment), '') IS NOT NULL
  ),
  CONSTRAINT approval_actions_scope_type_ck CHECK (
    scope_type IN ('COMPANY', 'BRANCH', 'WAREHOUSE', 'COUNTER')
  ),
  CONSTRAINT approval_actions_version_progression_ck CHECK (
    request_version_after > request_version_before
  )
);

CREATE INDEX approval_actions_request_idx
  ON approval_actions (company_id, approval_request_id, occurred_at, id);
CREATE INDEX approval_actions_actor_idx
  ON approval_actions (company_id, actor_id, occurred_at, id);

CREATE TRIGGER approval_actions_same_company_scope
BEFORE INSERT OR UPDATE OF company_id, scope_type, scope_id
ON approval_actions
FOR EACH ROW EXECUTE FUNCTION enforce_approval_scope_company();

CREATE OR REPLACE FUNCTION block_approval_action_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'approval_actions are append-only';
END;
$$;

CREATE TRIGGER approval_actions_no_update_delete
BEFORE UPDATE OR DELETE ON approval_actions
FOR EACH ROW EXECUTE FUNCTION block_approval_action_mutation();

INSERT INTO permissions (id, code, module, action, description, sensitive, created_by, updated_by)
VALUES
  ('10000000-0000-4000-8000-000000000024', 'approval.request.read', 'approval.request', 'read', 'Read visible or assigned approval requests', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000025', 'approval.action.create', 'approval.action', 'create', 'Record an authorized approval action', true, NULL, NULL)
ON CONFLICT (code) DO UPDATE SET
  module = EXCLUDED.module,
  action = EXCLUDED.action,
  description = EXCLUDED.description,
  sensitive = EXCLUDED.sensitive,
  updated_at = now(),
  version_no = permissions.version_no + 1;
