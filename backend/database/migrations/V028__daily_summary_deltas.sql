-- V028: a day whose snapshots predate the per-sample deltas has no served
-- figure at all. Saying "0 vehicles" would be wrong; the row now says NULL and
-- the summary shows a dash.

ALTER TABLE daily_summary ALTER COLUMN served DROP NOT NULL;
ALTER TABLE daily_summary ADD COLUMN IF NOT EXISTS delta_samples INTEGER NOT NULL DEFAULT 0;
