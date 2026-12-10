-- V023: whether an AI decision's cost was the provider's own figure or a guess.
--
-- OpenRouter reports the cost of each call when asked; other providers do not,
-- so the cost is worked out from the catalogue price and, when even that is
-- unknown, from a fallback. The flag lets the console show "≈" next to spend
-- that was estimated rather than measured.

ALTER TABLE ai_decision
  ADD COLUMN IF NOT EXISTS cost_estimated BOOLEAN NOT NULL DEFAULT FALSE;
