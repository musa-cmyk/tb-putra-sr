ALTER TABLE user_sessions
  ADD CONSTRAINT user_sessions_warehouse_requires_branch_ck CHECK (
    selected_warehouse_id IS NULL OR selected_branch_id IS NOT NULL
  ),
  ADD CONSTRAINT user_sessions_counter_requires_context_ck CHECK (
    selected_counter_id IS NULL
    OR (selected_branch_id IS NOT NULL AND selected_warehouse_id IS NOT NULL)
  );

ALTER TABLE counters
  ADD CONSTRAINT counters_company_branch_warehouse_id_uq
  UNIQUE (company_id, branch_id, default_warehouse_id, id);

ALTER TABLE user_sessions
  ADD CONSTRAINT user_sessions_counter_warehouse_fk
  FOREIGN KEY (company_id, selected_branch_id, selected_warehouse_id, selected_counter_id)
  REFERENCES counters(company_id, branch_id, default_warehouse_id, id) ON DELETE RESTRICT;

ALTER TABLE refresh_tokens
  ADD CONSTRAINT refresh_tokens_consumption_fields_ck CHECK (
    (consumed_at IS NULL AND replaced_by_refresh_token_id IS NULL
      AND rotation_idempotency_key IS NULL AND rotation_request_hash IS NULL)
    OR
    (consumed_at IS NOT NULL AND replaced_by_refresh_token_id IS NOT NULL
      AND rotation_idempotency_key IS NOT NULL AND rotation_request_hash IS NOT NULL)
  );

ALTER TABLE auth_challenges
  ADD CONSTRAINT auth_challenges_session_purpose_ck CHECK (
    purpose = 'LOGIN_MFA' OR user_session_id IS NOT NULL
  );

CREATE OR REPLACE FUNCTION enforce_user_role_no_overlap() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  has_overlap boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'user-role:' || NEW.company_id::text || ':' || NEW.user_id::text || ':' || NEW.role_id::text,
    0
  ));
  IF TG_OP = 'UPDATE' THEN
    SELECT EXISTS(
      SELECT 1
      FROM user_roles ur
      WHERE ur.company_id = NEW.company_id
        AND ur.user_id = NEW.user_id
        AND ur.role_id = NEW.role_id
        AND NOT (
          ur.company_id = OLD.company_id
          AND ur.user_id = OLD.user_id
          AND ur.role_id = OLD.role_id
          AND ur.effective_from = OLD.effective_from
        )
        AND tstzrange(ur.effective_from, ur.effective_to, '[)')
          && tstzrange(NEW.effective_from, NEW.effective_to, '[)')
    ) INTO has_overlap;
  ELSE
    SELECT EXISTS(
      SELECT 1
      FROM user_roles ur
      WHERE ur.company_id = NEW.company_id
        AND ur.user_id = NEW.user_id
        AND ur.role_id = NEW.role_id
        AND tstzrange(ur.effective_from, ur.effective_to, '[)')
          && tstzrange(NEW.effective_from, NEW.effective_to, '[)')
    ) INTO has_overlap;
  END IF;

  IF has_overlap THEN
    RAISE EXCEPTION 'user role effective intervals must not overlap' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER user_roles_no_overlap
BEFORE INSERT OR UPDATE OF company_id, user_id, role_id, effective_from, effective_to
ON user_roles
FOR EACH ROW EXECUTE FUNCTION enforce_user_role_no_overlap();

CREATE OR REPLACE FUNCTION enforce_refresh_family_expiry() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  session_expiry timestamptz;
BEGIN
  SELECT absolute_expires_at INTO session_expiry
  FROM user_sessions
  WHERE company_id=NEW.company_id AND id=NEW.user_session_id;
  IF session_expiry IS NOT NULL AND NEW.absolute_expires_at > session_expiry THEN
    RAISE EXCEPTION 'refresh family expiry must not exceed session expiry' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER refresh_families_expiry_boundary
BEFORE INSERT OR UPDATE OF company_id, user_session_id, absolute_expires_at
ON refresh_token_families
FOR EACH ROW EXECUTE FUNCTION enforce_refresh_family_expiry();

CREATE OR REPLACE FUNCTION enforce_refresh_token_lineage() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  family_expiry timestamptz;
  parent_sequence bigint;
BEGIN
  SELECT absolute_expires_at INTO family_expiry
  FROM refresh_token_families
  WHERE company_id=NEW.company_id AND id=NEW.refresh_token_family_id;
  IF family_expiry IS NOT NULL AND NEW.expires_at > family_expiry THEN
    RAISE EXCEPTION 'refresh token expiry must not exceed family expiry' USING ERRCODE='23514';
  END IF;
  IF NEW.issued_at > NEW.expires_at THEN
    RAISE EXCEPTION 'refresh token expiry must follow issue time' USING ERRCODE='23514';
  END IF;
  IF NEW.retry_recoverable_until IS NOT NULL AND NEW.retry_recoverable_until > NEW.expires_at THEN
    RAISE EXCEPTION 'refresh retry window must not exceed token expiry' USING ERRCODE='23514';
  END IF;
  IF NEW.parent_refresh_token_id IS NOT NULL THEN
    SELECT sequence_no INTO parent_sequence
    FROM refresh_tokens
    WHERE company_id=NEW.company_id
      AND refresh_token_family_id=NEW.refresh_token_family_id
      AND id=NEW.parent_refresh_token_id;
    IF parent_sequence IS NOT NULL AND NEW.sequence_no <> parent_sequence + 1 THEN
      RAISE EXCEPTION 'refresh token sequence must follow its parent' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER refresh_tokens_lineage_boundary
BEFORE INSERT OR UPDATE OF company_id, refresh_token_family_id, sequence_no,
  parent_refresh_token_id, issued_at, expires_at, retry_recoverable_until
ON refresh_tokens
FOR EACH ROW EXECUTE FUNCTION enforce_refresh_token_lineage();
