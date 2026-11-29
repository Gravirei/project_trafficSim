-- V008: operator metrics backing the analytics + history screens.
--
-- The legacy `queue_history` table is keyed by numeric `signals.id` and is
-- only written by the legacy simulation engine, which the current desk does
-- not run. These rows are written when an authenticated desk pushes a
-- validated snapshot to POST /api/commands/:id/snapshot, so the data matches
-- the junction model actually used by the UI (junction_def.id, a TEXT key).
--
-- No operator/user identifiers are stored here: the table holds simulation
-- measurements only, so exposing it cannot leak account data.

CREATE TABLE IF NOT EXISTS metrics_snapshots (
    id             BIGSERIAL PRIMARY KEY,
    junction_id    TEXT NOT NULL REFERENCES junction_def(id) ON DELETE CASCADE,
    recorded_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sim_t          REAL    NOT NULL DEFAULT 0 CHECK (sim_t >= 0),
    phase          INTEGER NOT NULL DEFAULT 0 CHECK (phase BETWEEN 0 AND 15),
    interval       TEXT    NOT NULL CHECK (interval IN ('G', 'Y', 'R', 'WALK')),
    queues         JSONB   NOT NULL DEFAULT '[]'::jsonb,
    queue_max      INTEGER NOT NULL DEFAULT 0 CHECK (queue_max BETWEEN 0 AND 2000),
    queue_avg      REAL    NOT NULL DEFAULT 0 CHECK (queue_avg >= 0),
    wait_avg       REAL    NOT NULL DEFAULT 0 CHECK (wait_avg >= 0),
    wait_max       REAL    NOT NULL DEFAULT 0 CHECK (wait_max >= 0),
    served         INTEGER NOT NULL DEFAULT 0 CHECK (served >= 0),
    ped_active     BOOLEAN NOT NULL DEFAULT FALSE,
    preempt_active BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_metrics_junction_time ON metrics_snapshots (junction_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_metrics_time         ON metrics_snapshots (recorded_at DESC);
