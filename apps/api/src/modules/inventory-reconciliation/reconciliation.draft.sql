-- DRAFT ONLY. Not a migration; never applied by this slice.
-- Review against the actual approved schema before creating a new forward migration.
-- No business table/ledger changes and no grants. Existing run types are unaffected.
-- Source D migrations 000001..000047 do not create this canonical table.
-- Strict CREATE: if a proposed lab already has it, STOP for schema review;
-- do not skip validation via IF NOT EXISTS, replace, or reopen a sealed lab.
CREATE TABLE reconciliation_runs (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  run_type varchar(48) NOT NULL,
  scope_json jsonb NOT NULL,
  started_at timestamptz NOT NULL,
  completed_at timestamptz,
  status varchar(16) NOT NULL,
  mismatch_count integer NOT NULL DEFAULT 0 CHECK (mismatch_count >= 0),
  result_json jsonb,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  UNIQUE(company_id,id),
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX reconciliation_runs_type_started_idx ON reconciliation_runs(run_type,started_at);
CREATE INDEX reconciliation_runs_status_idx ON reconciliation_runs(status);
CREATE FUNCTION guard_inventory_on_hand_run_v1() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.run_type='INVENTORY_ON_HAND_V1' AND
      (NEW.status<>'QUEUED' OR NEW.completed_at IS NOT NULL OR NEW.result_json IS NOT NULL
       OR NEW.created_by IS NULL OR NEW.version_no<>1) THEN
      RAISE EXCEPTION 'New reconciliation must be queued without results' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='UPDATE' AND OLD.run_type<>'INVENTORY_ON_HAND_V1' AND NEW.run_type='INVENTORY_ON_HAND_V1' THEN
    RAISE EXCEPTION 'Reconciliation type cannot be promoted' USING ERRCODE='23514';
  END IF;
  IF OLD.run_type <> 'INVENTORY_ON_HAND_V1' THEN
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Immutable reconciliation evidence' USING ERRCODE='23514'; END IF;
  IF OLD.status IN ('COMPLETED','FAILED') AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Terminal reconciliation is immutable' USING ERRCODE='23514';
  END IF;
  IF NEW IS DISTINCT FROM OLD AND (NEW.version_no<>OLD.version_no+1 OR NEW.updated_by IS NULL) THEN
    RAISE EXCEPTION 'Reconciliation ROOT version/actor required' USING ERRCODE='23514';
  END IF;
  IF ROW(NEW.id,NEW.company_id,NEW.run_type,NEW.created_by,NEW.started_at,NEW.scope_json)
    IS DISTINCT FROM ROW(OLD.id,OLD.company_id,OLD.run_type,OLD.created_by,OLD.started_at,OLD.scope_json) THEN
    RAISE EXCEPTION 'Reconciliation identity is immutable' USING ERRCODE='23514';
  END IF;
  IF NEW.status<>OLD.status AND NOT
    ((OLD.status='QUEUED' AND NEW.status IN ('RUNNING','FAILED')) OR
     (OLD.status='RUNNING' AND NEW.status IN ('COMPLETED','FAILED'))) THEN
    RAISE EXCEPTION 'Invalid reconciliation transition' USING ERRCODE='23514';
  END IF;
  IF NEW.status='COMPLETED' AND (NEW.completed_at IS NULL OR NEW.result_json IS NULL
    OR NOT NEW.result_json ? 'snapshot' OR NOT NEW.result_json ? 'csv') THEN
    RAISE EXCEPTION 'Incomplete reconciliation result' USING ERRCODE='23514';
  END IF;
  IF NEW.status='FAILED' AND (NEW.result_json IS NULL OR NEW.result_json ? 'rows'
    OR NEW.result_json ? 'snapshot' OR NEW.result_json ? 'csv') THEN
    RAISE EXCEPTION 'Failed reconciliation cannot expose partial results' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER inventory_on_hand_run_v1_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON reconciliation_runs
  FOR EACH ROW EXECUTE FUNCTION guard_inventory_on_hand_run_v1();
