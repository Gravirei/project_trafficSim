-- V017: windowed wait and throughput.
--
-- `wait_avg` and `served` are cumulative since the simulator started, so they
-- climb for hours, reach thousands of seconds after a gridlock and reset on
-- every restart. They stay for the code that already reads them; these two
-- columns carry what a chart can honestly plot.
--
-- Both are nullable because every row written before this migration has no
-- value, and the analytics queries fall back for exactly those rows.

ALTER TABLE metrics_snapshots
  ADD COLUMN IF NOT EXISTS served_delta  INTEGER,
  ADD COLUMN IF NOT EXISTS wait_interval NUMERIC(8,2);

COMMENT ON COLUMN metrics_snapshots.served_delta IS
  'Vehicles served since the previous snapshot of this junction. NULL on the first snapshot after a start, and when the counter went backwards.';
COMMENT ON COLUMN metrics_snapshots.wait_interval IS
  'Mean wait of the vehicles counted in served_delta. NULL when served_delta is 0 or NULL.';

-- Throughput for the rows that predate the columns is derived from the steps
-- between consecutive `served` readings, which needs a window function over
-- every legacy row in the window. This partial index makes that an index-only
-- scan in the order the window wants; it empties out as the legacy rows age
-- past the seven-day retention.
CREATE INDEX IF NOT EXISTS idx_metrics_legacy_steps
  ON metrics_snapshots (junction_id, recorded_at)
  INCLUDE (served, queue_max, queue_avg, wait_avg, mode)
  WHERE served_delta IS NULL;
