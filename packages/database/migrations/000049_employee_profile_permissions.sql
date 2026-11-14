-- Locked API master pattern: admin.employee.read/create definitions only.
-- No user, role, scope, permission assignment, PG privilege or business default.
-- Existing canonical codes retain their IDs. Conflicting definitions fail closed.
INSERT INTO permissions (id,code,module,action,description,sensitive,created_by,updated_by)
VALUES
  ('e1000000-0000-4000-8000-000000004901','admin.employee.read','admin.employee','read','Read scoped employee profiles',true,NULL,NULL),
  ('e1000000-0000-4000-8000-000000004902','admin.employee.create','admin.employee','create','Create an employee profile without a login account',true,NULL,NULL)
ON CONFLICT (code) DO NOTHING;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM permissions p
    JOIN (VALUES ('admin.employee.read','read'),('admin.employee.create','create')) expected(code,action)
      ON p.code=expected.code
    WHERE p.module IS DISTINCT FROM 'admin.employee'
      OR p.action IS DISTINCT FROM expected.action OR p.sensitive IS DISTINCT FROM true
  ) THEN
    RAISE EXCEPTION 'Employee permission catalog definition mismatch' USING ERRCODE='23514';
  END IF;
END $$;
