INSERT INTO permissions (id, code, module, action, description, sensitive, created_by, updated_by)
VALUES
  ('10000000-0000-4000-8000-000000000026', 'master.category.read', 'master.category', 'read', 'Read categories', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000027', 'master.category.create', 'master.category', 'create', 'Create categories', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000028', 'master.category.update', 'master.category', 'update', 'Update categories', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000029', 'master.category.deactivate', 'master.category', 'deactivate', 'Activate or deactivate categories', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000030', 'master.brand.read', 'master.brand', 'read', 'Read brands', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000031', 'master.brand.create', 'master.brand', 'create', 'Create brands', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000032', 'master.brand.update', 'master.brand', 'update', 'Update brands', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000033', 'master.brand.deactivate', 'master.brand', 'deactivate', 'Activate or deactivate brands', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000034', 'master.unit.read', 'master.unit', 'read', 'Read units', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000035', 'master.unit.create', 'master.unit', 'create', 'Create units', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000036', 'master.unit.update', 'master.unit', 'update', 'Update units', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000037', 'master.unit.deactivate', 'master.unit', 'deactivate', 'Activate or deactivate units', false, NULL, NULL)
ON CONFLICT (code) DO UPDATE SET
  module = EXCLUDED.module,
  action = EXCLUDED.action,
  description = EXCLUDED.description,
  sensitive = EXCLUDED.sensitive,
  updated_at = now(),
  version_no = permissions.version_no + 1;
