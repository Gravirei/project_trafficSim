-- Stage 2 follow-up — make timestamps unambiguous instants.
--
-- `timestamp without time zone` stores a wall clock with no offset. Postgres
-- wrote UTC into these columns, but node-pg reads them back as local time, so
-- every comparison and every rendered timestamp was shifted by the server's
-- UTC offset. `password_changed_at` is used to invalidate tokens issued before
-- a password change, so the shift silently disabled that check.
--
-- The stored values are UTC wall clocks, so they are reinterpreted as UTC.

ALTER TABLE users
  ALTER COLUMN password_changed_at TYPE TIMESTAMPTZ
  USING password_changed_at AT TIME ZONE 'UTC';

ALTER TABLE audit_log
  ALTER COLUMN created_at TYPE TIMESTAMPTZ
  USING created_at AT TIME ZONE 'UTC';
