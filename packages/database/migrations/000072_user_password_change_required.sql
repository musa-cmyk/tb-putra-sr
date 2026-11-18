-- DEMO-B1 (Owner decision 2026-11-18): an administrator gives a new or locked-out employee a
-- temporary password; the employee must choose their own password before any session is issued.
-- Additive only: existing users keep password_change_required=false and behave as before.
ALTER TABLE users
  ADD COLUMN password_change_required boolean NOT NULL DEFAULT false,
  ADD COLUMN password_changed_at timestamptz,
  ADD CONSTRAINT users_password_change_requires_hash_ck
    CHECK (NOT password_change_required OR password_hash IS NOT NULL);
