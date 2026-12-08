-- Stage 7 — mode-aware metrics and the Experiment feature.

-- A mode comparison needs to know which mode produced each sample.
ALTER TABLE metrics_snapshots
  ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'actuated';

CREATE INDEX IF NOT EXISTS idx_metrics_mode ON metrics_snapshots(junction_id, mode, recorded_at DESC);

-- An experiment is a saved, repeatable comparison. It never touches a live
-- junction: it runs the same demand through several modes in a sandbox.
CREATE TABLE IF NOT EXISTS experiments (
    id             BIGSERIAL PRIMARY KEY,
    junction_id    TEXT NOT NULL REFERENCES junction_def(id) ON DELETE CASCADE,
    created_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
    name           TEXT NOT NULL,
    seed           BIGINT NOT NULL,
    duration_s     INTEGER NOT NULL CHECK (duration_s BETWEEN 60 AND 7200),
    demand_profile JSONB NOT NULL,
    modes          TEXT[] NOT NULL,
    status         TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'running', 'complete', 'failed')),
    error          TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_experiments_junction ON experiments(junction_id, created_at DESC);

-- One row per mode per experiment.
CREATE TABLE IF NOT EXISTS experiment_runs (
    id            BIGSERIAL PRIMARY KEY,
    experiment_id BIGINT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
    mode          TEXT NOT NULL,
    served        INTEGER NOT NULL,
    avg_wait      NUMERIC(10,3) NOT NULL,
    p95_queue     NUMERIC(10,3) NOT NULL,
    peak_queue    INTEGER NOT NULL,
    throughput    NUMERIC(10,3) NOT NULL,
    UNIQUE (experiment_id, mode)
);

CREATE INDEX IF NOT EXISTS idx_experiment_runs ON experiment_runs(experiment_id);
