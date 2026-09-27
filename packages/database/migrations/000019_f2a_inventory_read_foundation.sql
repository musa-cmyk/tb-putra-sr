INSERT INTO permissions (id, code, module, action, description, sensitive, created_by, updated_by)
VALUES
  ('10000000-0000-4000-8000-000000000067', 'inventory.balance.read', 'inventory.balance', 'read', 'Read canonical stock balance projections in effective warehouse scope', false, NULL, NULL),
  ('10000000-0000-4000-8000-000000000068', 'inventory.ledger.read', 'inventory.ledger', 'read', 'Read immutable inventory ledger and reconciliation evidence in effective scope', false, NULL, NULL)
ON CONFLICT (code) DO UPDATE SET
  module=EXCLUDED.module,
  action=EXCLUDED.action,
  description=EXCLUDED.description,
  sensitive=EXCLUDED.sensitive,
  updated_at=now(),
  version_no=permissions.version_no+1;

CREATE INDEX inventory_ledger_movement_time_idx
  ON inventory_ledger (company_id, movement_type, occurred_at DESC, id DESC);

CREATE INDEX inventory_ledger_reference_time_idx
  ON inventory_ledger (company_id, reference_type, reference_id, occurred_at DESC, id DESC);

CREATE INDEX stock_balances_updated_cursor_idx
  ON stock_balances (company_id, updated_at DESC, sku_id DESC, stock_location_id DESC);
