-- Canonical creation permission definition only. No assignment or grant.
INSERT INTO permissions (id,code,module,action,description,sensitive,created_by,updated_by)
VALUES ('e1000000-0000-4000-8000-000000005201','admin.reason_code.create','admin.reason_code','create',
  'Create a scoped reason definition without editing existing rules or bypassing applicable approval',true,NULL,NULL)
ON CONFLICT (code) DO NOTHING;
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM permissions WHERE code='admin.reason_code.create'
    AND (module IS DISTINCT FROM 'admin.reason_code' OR action IS DISTINCT FROM 'create' OR sensitive IS DISTINCT FROM true)) THEN
    RAISE EXCEPTION 'Reason-code creation permission catalog definition mismatch' USING ERRCODE='23514';
  END IF;
END $$;
