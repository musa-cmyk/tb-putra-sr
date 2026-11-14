-- Definitions only; no assignment, GRANT, policy seed or operational mutation.
INSERT INTO permissions(id,code,module,action,description,sensitive,created_by,updated_by)
VALUES
 ('e1000000-0000-4000-8000-000000005401','admin.branch.deactivate','admin.branch','deactivate','Propose guarded branch deactivation for independent approval',true,NULL,NULL),
 ('e1000000-0000-4000-8000-000000005402','admin.warehouse.deactivate','admin.warehouse','deactivate','Propose guarded warehouse deactivation for independent approval',true,NULL,NULL),
 ('e1000000-0000-4000-8000-000000005403','admin.counter.deactivate','admin.counter','deactivate','Propose guarded counter deactivation for independent approval',true,NULL,NULL)
ON CONFLICT(code) DO NOTHING;
DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM permissions p JOIN (VALUES
   ('admin.branch.deactivate','admin.branch'),('admin.warehouse.deactivate','admin.warehouse'),('admin.counter.deactivate','admin.counter')
 ) AS expected(code,module) ON expected.code=p.code
 WHERE p.module IS DISTINCT FROM expected.module OR p.action IS DISTINCT FROM 'deactivate' OR p.sensitive IS DISTINCT FROM true) THEN
  RAISE EXCEPTION 'Organization deactivation permission definition mismatch' USING ERRCODE='23514';
 END IF;
END $$;
