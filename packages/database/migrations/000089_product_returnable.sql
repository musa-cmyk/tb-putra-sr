-- RET-02 (Owner decision 2026-11-26, `OPERATIONS_POLICY_OWNER_DECISION_2026-11-26.md`; BR-10.11
-- category exclusions are CONFIG): a per-product "boleh diretur" flag on the product master.
-- Products that may not be returned (cat tinting / opened-seal paint, goods cut or bent to size,
-- cut-per-metre cable/hose/carpet/gutter, special orders) are marked false by the Owner; the
-- physical condition of each returned line is still inspected on receipt (BR-10.04).
-- Additive only: existing products stay returnable.
ALTER TABLE products ADD COLUMN returnable boolean NOT NULL DEFAULT true;
