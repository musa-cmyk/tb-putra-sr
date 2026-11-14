-- PRC-05: an active or direct-post cash method context must always be bound to an approval request.
-- Before this, a row with approval_request_id IS NULL and no payment_configuration_subjects row skipped
-- both check_cash_configuration_approval and guard_cash_configuration_write, so a direct database write
-- could enable cash posting without maker-checker approval (and overlap another active context).
-- The only application writer (PaymentConfigurationAdapter) always sets approval_request_id, so the
-- approved path is unchanged; inactive, non-posting rows remain allowed. No data, GRANT or seed.
ALTER TABLE payment_method_contexts
  ADD CONSTRAINT payment_method_contexts_enabled_requires_approval
  CHECK (NOT (active OR direct_post_enabled) OR approval_request_id IS NOT NULL);
