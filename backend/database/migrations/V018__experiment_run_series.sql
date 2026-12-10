-- V018: what a run looked like over time, and how long its worst vehicle waited.
--
-- The comparison tiles need the longest wait, which the runner already knows
-- but did not store. The queue-over-time and vehicles-served charts need a
-- series, which nothing stored at all.
--
-- Both are nullable: runs recorded before this migration have neither, and the
-- page says so rather than drawing a line it cannot source.

ALTER TABLE experiment_runs
  ADD COLUMN IF NOT EXISTS max_wait NUMERIC(10,3),
  ADD COLUMN IF NOT EXISTS series   JSONB;

COMMENT ON COLUMN experiment_runs.max_wait IS
  'Longest wait any vehicle in the run experienced, in simulated seconds.';
COMMENT ON COLUMN experiment_runs.series IS
  'Array of {t, queue, served}, sampled every 15 simulated seconds. NULL for runs recorded before V018.';
