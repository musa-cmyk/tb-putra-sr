-- CSH02-OPEN-01..04 / BR-11.01/02/05. Additive source only, never auto-apply.
-- 000055 and every older migration remain frozen. No account, role assignment or GRANT.
INSERT INTO permissions(id,code,module,action,description,sensitive,created_by,updated_by)
VALUES ('e1000000-0000-4000-8000-000000005601','cash.session.open','cash.session','open',
  'Open own scoped cashier session with explicit opening cash',true,NULL,NULL)
ON CONFLICT(code) DO NOTHING;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM permissions WHERE code='cash.session.open'
    AND (module IS DISTINCT FROM 'cash.session' OR action IS DISTINCT FROM 'open' OR sensitive IS DISTINCT FROM true)) THEN
    RAISE EXCEPTION 'Cash session open catalog definition mismatch' USING ERRCODE='23514';
  END IF;
END $$;

-- Missing migration => missing function => opening fails closed. The canonical runner
-- installs this function and its three policy triggers atomically, in one migration.
-- Nonblocking on the opener avoids reverse actor/parent/policy lock waits.
CREATE FUNCTION cash_opening_policy_gate(uuid) RETURNS boolean
LANGUAGE sql VOLATILE STRICT AS $$
  SELECT pg_try_advisory_xact_lock(hashtextextended('cash-opening-policy:' || $1::text,0))
$$;
CREATE FUNCTION guard_cash_opening_policy_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE keys text[] := ARRAY[]::text[]; gate_key text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    IF OLD.action_code='cash.session.open' THEN
      keys := array_append(keys,'cash-opening-policy:' || OLD.company_id::text);
    END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    IF NEW.action_code='cash.session.open' THEN
      keys := array_append(keys,'cash-opening-policy:' || NEW.company_id::text);
    END IF;
  END IF;
  FOR gate_key IN SELECT DISTINCT k FROM unnest(keys) AS t(k) ORDER BY k LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(gate_key,0));
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
-- Separate WHEN clauses keep OLD/NEW valid for their respective events and leave
-- unrelated actions untouched. No approval state, checker or policy condition is changed.
CREATE TRIGGER cash_opening_policy_insert_guard BEFORE INSERT ON approval_policies
  FOR EACH ROW WHEN (NEW.action_code='cash.session.open')
  EXECUTE FUNCTION guard_cash_opening_policy_change();
CREATE TRIGGER cash_opening_policy_update_guard BEFORE UPDATE ON approval_policies
  FOR EACH ROW WHEN (OLD.action_code='cash.session.open' OR NEW.action_code='cash.session.open')
  EXECUTE FUNCTION guard_cash_opening_policy_change();
CREATE TRIGGER cash_opening_policy_delete_guard BEFORE DELETE ON approval_policies
  FOR EACH ROW WHEN (OLD.action_code='cash.session.open')
  EXECUTE FUNCTION guard_cash_opening_policy_change();
