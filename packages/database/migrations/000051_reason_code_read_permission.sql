-- Locked canonical reason-code read permission definition only. No grants or assignments.
INSERT INTO permissions (id,code,module,action,description,sensitive,created_by,updated_by)
VALUES ('e1000000-0000-4000-8000-000000005101','admin.reason_code.read','admin.reason_code','read',
  'Read company-scoped operational reason definitions without changing their rules',false,NULL,NULL)
ON CONFLICT (code) DO NOTHING;
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM permissions WHERE code='admin.reason_code.read'
    AND (module IS DISTINCT FROM 'admin.reason_code' OR action IS DISTINCT FROM 'read' OR sensitive IS DISTINCT FROM false)) THEN
    RAISE EXCEPTION 'Reason-code read permission catalog definition mismatch' USING ERRCODE='23514';
  END IF;
END $$;
