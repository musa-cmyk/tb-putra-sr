INSERT INTO permissions (id, code, module, action, description, sensitive, created_by, updated_by)
VALUES
  ('10000000-0000-4000-8000-000000000038', 'master.product.read', 'master.product', 'read', 'Read products', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000039', 'master.product.create', 'master.product', 'create', 'Create products', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000040', 'master.product.update', 'master.product', 'update', 'Update products', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000041', 'master.product.deactivate', 'master.product', 'deactivate', 'Activate or deactivate products', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000042', 'master.sku.read', 'master.sku', 'read', 'Read product SKUs', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000043', 'master.sku.create', 'master.sku', 'create', 'Create product SKUs with their mandatory base unit', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000044', 'master.sku.update', 'master.sku', 'update', 'Update mutable product SKU metadata', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000045', 'master.sku.deactivate', 'master.sku', 'deactivate', 'Activate or deactivate product SKUs', false, NULL, NULL)
ON CONFLICT (code) DO UPDATE SET
  module = EXCLUDED.module,
  action = EXCLUDED.action,
  description = EXCLUDED.description,
  sensitive = EXCLUDED.sensitive,
  updated_at = now(),
  version_no = permissions.version_no + 1;
