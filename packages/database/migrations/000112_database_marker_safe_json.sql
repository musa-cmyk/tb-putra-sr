-- DB-MARKER-01 (Owner 2026-12-17): on a managed PostgreSQL (Supabase) the database already has a
-- plain-text comment ("default administrative connection database"). Two functions read that comment
-- as JSON to recognise a disposable LOCAL024 test database, so the cast failed with 22P02 and every
-- sales confirmation was refused ("A supplied value is invalid"). The comment is now read as JSON only
-- when it is valid JSON; any other comment simply means "not a disposable test database", which is
-- what both functions already meant by an absent comment. No rule changes.
CREATE FUNCTION tbpsr_database_marker() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN pg_input_is_valid(d.c,'jsonb') THEN d.c::jsonb END
  FROM (SELECT shobj_description(oid,'pg_database') c FROM pg_database
    WHERE datname=current_database()) d
$$;

DO $$
DECLARE
  target regprocedure;
  source text;
  fixed text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'sales_runtime_permitted(uuid)'::regprocedure,
    'guard_sales_order_approval_history()'::regprocedure
  ] LOOP
    source := pg_get_functiondef(target);
    fixed := replace(source, 'shobj_description(oid,''pg_database'')::jsonb', 'tbpsr_database_marker()');
    IF fixed = source OR position('shobj_description' IN fixed) > 0 THEN
      RAISE EXCEPTION 'DB-MARKER-01: unexpected source for %', target;
    END IF;
    EXECUTE fixed;
  END LOOP;
END
$$;
