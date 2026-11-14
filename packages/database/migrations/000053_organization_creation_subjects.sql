-- Source-only additive migration. No policy, assignment, grant or operational location seed.
-- Nonoperational immutable anchor; definition and decision history remain canonical F0-B.
CREATE TABLE organization_creation_subjects (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  kind varchar(16) NOT NULL CHECK (kind IN ('branch','warehouse','counter')),
  code varchar(32) NOT NULL CHECK (length(btrim(code)) > 0 AND code = btrim(code)),
  branch_id uuid,
  default_warehouse_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT organization_creation_company_id_uq UNIQUE(company_id,id),
  CONSTRAINT organization_creation_actor_fk FOREIGN KEY(company_id,created_by)
    REFERENCES users(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT organization_creation_branch_fk FOREIGN KEY(company_id,branch_id)
    REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT organization_creation_warehouse_fk FOREIGN KEY(company_id,branch_id,default_warehouse_id)
    REFERENCES warehouses(company_id,branch_id,id) ON DELETE RESTRICT,
  CONSTRAINT organization_creation_shape_ck CHECK (
    (kind='branch' AND branch_id IS NULL AND default_warehouse_id IS NULL) OR
    (kind='warehouse' AND branch_id IS NOT NULL AND default_warehouse_id IS NULL) OR
    (kind='counter' AND branch_id IS NOT NULL AND default_warehouse_id IS NOT NULL)
  )
);
CREATE INDEX organization_creation_code_idx ON organization_creation_subjects(company_id,kind,code,branch_id);
CREATE FUNCTION block_organization_creation_subject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'organization creation identity and parent binding are immutable';
END;
$$;
CREATE TRIGGER organization_creation_subject_immutable BEFORE UPDATE OR DELETE ON organization_creation_subjects
  FOR EACH ROW EXECUTE FUNCTION block_organization_creation_subject_mutation();

-- Locked permission names, definitions only: no role assignment, scope assignment or GRANT.
-- Directory reads expose IDs/codes/names only; structural creation is sensitive and always F0-B.
INSERT INTO permissions(id,code,module,action,description,sensitive,created_by,updated_by)
VALUES
 ('e1000000-0000-4000-8000-000000005301','admin.branch.create','admin.branch','create','Propose a branch for independent final approval',true,NULL,NULL),
 ('e1000000-0000-4000-8000-000000005302','admin.warehouse.create','admin.warehouse','create','Propose a warehouse for independent final approval',true,NULL,NULL),
 ('e1000000-0000-4000-8000-000000005303','admin.counter.create','admin.counter','create','Propose a counter for independent final approval',true,NULL,NULL),
 ('e1000000-0000-4000-8000-000000005304','admin.branch.read','admin.branch','read','Read the scoped organization directory',false,NULL,NULL),
 ('e1000000-0000-4000-8000-000000005305','admin.warehouse.read','admin.warehouse','read','Read scoped warehouse directory and parent choices',false,NULL,NULL),
 ('e1000000-0000-4000-8000-000000005306','admin.counter.read','admin.counter','read','Read scoped counter directory',false,NULL,NULL)
ON CONFLICT(code) DO NOTHING;
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM permissions p
    JOIN (VALUES
      ('admin.branch.create','admin.branch','create',true),
      ('admin.warehouse.create','admin.warehouse','create',true),
      ('admin.counter.create','admin.counter','create',true),
      ('admin.branch.read','admin.branch','read',false),
      ('admin.warehouse.read','admin.warehouse','read',false),
      ('admin.counter.read','admin.counter','read',false)
    ) AS expected(code,module,action,sensitive) ON expected.code=p.code
    WHERE p.module IS DISTINCT FROM expected.module OR p.action IS DISTINCT FROM expected.action
      OR p.sensitive IS DISTINCT FROM expected.sensitive) THEN
    RAISE EXCEPTION 'Organization permission catalog definition mismatch' USING ERRCODE='23514';
  END IF;
END $$;
