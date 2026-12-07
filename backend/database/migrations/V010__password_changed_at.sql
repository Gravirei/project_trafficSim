-- Stage 2 follow-up — invalidate tokens issued before a password change.
--
-- Without this, a bearer token stays valid for its full lifetime after the
-- account changes its password, so a stolen token survives the remediation.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMP NOT NULL DEFAULT NOW();

-- Existing tokens were issued before this column existed; backdate the seeded
-- accounts so the currently-valid sessions are not signed out by the migration.
UPDATE users SET password_changed_at = created_at WHERE password_changed_at > created_at;
