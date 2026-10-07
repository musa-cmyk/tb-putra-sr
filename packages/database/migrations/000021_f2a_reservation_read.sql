-- INV-03 is read-only. Reservation mutations remain owned by transfer commands.
-- This is a system permission catalog seed, never a business role/policy seed.
INSERT INTO permissions (id, code, module, action, description, sensitive, created_by, updated_by)
VALUES ('10000000-0000-4000-8000-000000000069', 'inventory.reservation.read', 'inventory.reservation', 'read', 'Read active and historical transfer reservations in effective warehouse scope', false, NULL, NULL);

CREATE INDEX stock_reservations_updated_cursor_idx
  ON stock_reservations (company_id, updated_at DESC, id DESC);
