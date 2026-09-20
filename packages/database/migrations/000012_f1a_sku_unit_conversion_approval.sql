INSERT INTO permissions(id, code, module, action, description, sensitive, created_by, updated_by)
VALUES
  ('10000000-0000-4000-8000-000000000046', 'master.sku_unit.read', 'master.sku_unit', 'read', 'Read SKU unit conversion revisions', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000047', 'master.sku_unit.create', 'master.sku_unit', 'create', 'Propose an alternate SKU unit conversion', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000048', 'master.sku_unit.update', 'master.sku_unit', 'update', 'Propose a superseding SKU unit conversion revision', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000049', 'master.sku_unit.deactivate', 'master.sku_unit', 'deactivate', 'Propose deactivation of an alternate SKU unit conversion', false, NULL, NULL)
ON CONFLICT (code) DO UPDATE SET
  module = EXCLUDED.module,
  action = EXCLUDED.action,
  description = EXCLUDED.description,
  sensitive = EXCLUDED.sensitive,
  updated_at = now(),
  version_no = permissions.version_no + 1;

CREATE UNIQUE INDEX approval_requests_open_sku_unit_lineage_uq
  ON approval_requests (
    company_id,
    (proposed_payload_json ->> 'sku_id'),
    (proposed_payload_json ->> 'unit_id')
  )
  WHERE subject_type = 'master.sku_unit'
    AND status IN ('PENDING', 'IN_REVIEW');
