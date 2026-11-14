-- DRAFT ONLY: not registered/applied by this source batch.
-- Read-only catalogue assertions for a later separately authorized lab preflight.
-- Run before the forward AUD01 schema plan; no INSERT/UPDATE/GRANT/assignment,
-- credentials, implicit administrator access or automatic catalogue repair.
-- IDs, sensitivity policy and row/version hashes must additionally be reviewed
-- and pinned against the actual target. Presence is not authority for an actor.
-- Only three metadata pairs are established by the frozen D catalogue. NULL
-- below means NOT DETERMINED, never a default for creating a permission row.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM (VALUES
      ('reconciliation.run', 'reconciliation', 'run'),
      ('reconciliation.read', NULL, NULL),
      ('inventory.ledger.read', 'inventory.ledger', 'read'),
      ('inventory.balance.read', 'inventory.balance', 'read'),
      ('report.generate', NULL, NULL),
      ('report.read', NULL, NULL),
      ('attachment.read', NULL, NULL)
    ) AS required(code,expected_module,expected_action)
    LEFT JOIN permissions p ON p.code=required.code
    WHERE p.id IS NULL
      OR (required.expected_module IS NOT NULL AND p.module IS DISTINCT FROM required.expected_module)
      OR (required.expected_action IS NOT NULL AND p.action IS DISTINCT FROM required.expected_action)
  ) THEN
    RAISE EXCEPTION 'AUD01_CATALOG_INCOMPLETE_OR_MISMATCHED' USING ERRCODE='23514';
  END IF;
END;
$$;
