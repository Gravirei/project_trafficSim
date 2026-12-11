-- V031: the language and theme an operator chose, so their console looks the
-- same in another browser.
--
-- Both are nullable: null means the account has never chosen one, and the
-- browser's own setting stands. The API writes only the caller's own row.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS locale TEXT CHECK (locale IS NULL OR locale IN ('en', 'ja', 'zh', 'ko')),
  ADD COLUMN IF NOT EXISTS theme TEXT CHECK (theme IS NULL OR theme IN ('dark', 'light', 'system'));
