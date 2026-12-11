-- V027: one row per junction per day, so a month or a week of history is a
-- handful of rows rather than a scan of every snapshot.
--
-- A day is an Asia/Dhaka day, the same boundary the shifts use. The nightly
-- job fills yesterday's rows and a backfill fills the rest; "today" is
-- computed live with the same query, so a summary never reads a stale row.

CREATE TABLE IF NOT EXISTS daily_summary (
    junction_id   TEXT NOT NULL REFERENCES junction_def(id) ON DELETE CASCADE,
    day           DATE NOT NULL,
    /** Vehicles served, from the per-snapshot deltas. */
    served        INTEGER NOT NULL DEFAULT 0,
    /** Mean wait weighted by the vehicles each sample served. NULL with no deltas. */
    wait_weighted DOUBLE PRECISION,
    p95_queue     DOUBLE PRECISION,
    peak_queue    DOUBLE PRECISION,
    /** rule → how many alerts opened that day, muted ones left out. */
    alerts        JSONB NOT NULL DEFAULT '{}'::jsonb,
    muted_alerts  INTEGER NOT NULL DEFAULT 0,
    incidents     INTEGER NOT NULL DEFAULT 0,
    /** Simulator restarts, from the sys rows the charts already annotate. */
    restarts      INTEGER NOT NULL DEFAULT 0,
    /** mode → minutes the junction spent in it. */
    mode_minutes  JSONB NOT NULL DEFAULT '{}'::jsonb,
    ai_decisions  INTEGER NOT NULL DEFAULT 0,
    ai_actions    INTEGER NOT NULL DEFAULT 0,
    samples       INTEGER NOT NULL DEFAULT 0,
    first_at      TIMESTAMPTZ,
    last_at       TIMESTAMPTZ,
    computed_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (junction_id, day)
);

CREATE INDEX IF NOT EXISTS idx_daily_summary_day ON daily_summary (day);
