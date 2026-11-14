-- Locked employee PATCH metadata permission definition only. No assignment or DB grant.
INSERT INTO permissions (id,code,module,action,description,sensitive,created_by,updated_by)
VALUES ('e1000000-0000-4000-8000-000000005001','admin.employee.update','admin.employee','update',
  'Update scoped employee metadata without changing login authority or assignments',true,NULL,NULL)
ON CONFLICT (code) DO NOTHING;
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM permissions WHERE code='admin.employee.update'
    AND (module IS DISTINCT FROM 'admin.employee' OR action IS DISTINCT FROM 'update' OR sensitive IS DISTINCT FROM true)) THEN
    RAISE EXCEPTION 'Employee metadata permission catalog definition mismatch' USING ERRCODE='23514';
  END IF;
END $$;
