-- V020: the Agent inbox — incidents, suggestions, briefings and read state.
--
-- Everything here is produced by deterministic analysers. A model, when one is
-- configured, may only rewrite the `analysis` and `why` text; the numbers and
-- the action come from the analyser, so the inbox works with no model at all.

CREATE TABLE IF NOT EXISTS incident (
    id          BIGSERIAL PRIMARY KEY,
    /** Stable key, so a re-run updates the open incident instead of adding another. */
    key         TEXT NOT NULL,
    kind        TEXT NOT NULL,
    title       TEXT NOT NULL,
    severity    TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
    rules       TEXT[] NOT NULL DEFAULT '{}',
    junction_ids TEXT[] NOT NULL DEFAULT '{}',
    analysis    TEXT NOT NULL DEFAULT '',
    confidence  NUMERIC(4,3) NOT NULL DEFAULT 0
                CHECK (confidence >= 0 AND confidence <= 1),
    steps       JSONB NOT NULL DEFAULT '[]'::jsonb,
    status      TEXT NOT NULL DEFAULT 'open'
                CHECK (status IN ('open', 'resolved', 'closed')),
    opened_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_incident_status ON incident (status, opened_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_incident_open_key
  ON incident (key) WHERE status = 'open';

-- An alert can belong to one incident and can be muted while that incident is
-- open, which is how a flapping hardware rule stops drowning the inbox.
ALTER TABLE alerts
  ADD COLUMN IF NOT EXISTS incident_id BIGINT REFERENCES incident(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS muted BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_alerts_incident ON alerts (incident_id);

CREATE TABLE IF NOT EXISTS suggestion (
    id           BIGSERIAL PRIMARY KEY,
    /** Stable key, so a re-run updates the pending suggestion instead of adding another. */
    key          TEXT NOT NULL,
    kind         TEXT NOT NULL
                 CHECK (kind IN ('timing', 'prefer', 'mode', 'wave', 'rule', 'wo')),
    junction_ids TEXT[] NOT NULL DEFAULT '{}',
    title        TEXT NOT NULL,
    /** Evidence strings, each carrying the number it is based on. */
    why          JSONB NOT NULL DEFAULT '[]'::jsonb,
    /** The exact parameters an approval would apply. */
    action       JSONB NOT NULL DEFAULT '{}'::jsonb,
    /** The simulator comparison, or null with a reason it could not be run. */
    test         JSONB,
    test_reason  TEXT,
    safety       JSONB NOT NULL DEFAULT '{}'::jsonb,
    confidence   NUMERIC(4,3) NOT NULL DEFAULT 0
                 CHECK (confidence >= 0 AND confidence <= 1),
    risk         TEXT NOT NULL DEFAULT 'low'
                 CHECK (risk IN ('low', 'medium', 'high')),
    status       TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'approved', 'rejected', 'snoozed',
                                   'applied', 'undone', 'expired')),
    decided_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    decided_at   TIMESTAMPTZ,
    reason       TEXT,
    source       TEXT NOT NULL DEFAULT 'analyser'
                 CHECK (source IN ('review', 'analyser', 'assistant', 'incident')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_suggestion_status ON suggestion (status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_suggestion_open_key
  ON suggestion (key) WHERE status IN ('pending', 'snoozed');
CREATE INDEX IF NOT EXISTS idx_suggestion_junctions ON suggestion USING GIN (junction_ids);

CREATE TABLE IF NOT EXISTS briefing (
    id          BIGSERIAL PRIMARY KEY,
    window_from TIMESTAMPTZ NOT NULL,
    window_to   TIMESTAMPTZ NOT NULL,
    body        TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_briefing_time ON briefing (created_at DESC);

-- Unread state is per account, so two operators do not share a "read" flag.
CREATE TABLE IF NOT EXISTS inbox_read (
    user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_kind TEXT NOT NULL CHECK (item_kind IN ('suggestion', 'incident', 'alert', 'decision', 'briefing')),
    item_id   BIGINT NOT NULL,
    read_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, item_kind, item_id)
);

-- What a model call was for, and which suggestion it produced.
ALTER TABLE ai_decision
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'review'
    CHECK (source IN ('review', 'assistant', 'briefing', 'suggestion', 'test')),
  ADD COLUMN IF NOT EXISTS suggestion_id BIGINT REFERENCES suggestion(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_ai_decision_source ON ai_decision (source, decided_at DESC);

-- A suggestion's applied parameters, so an approval can be undone for 24 h.
ALTER TABLE ai_applied
  ADD COLUMN IF NOT EXISTS suggestion_id BIGINT REFERENCES suggestion(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_ai_applied_suggestion
  ON ai_applied (suggestion_id) WHERE undone_at IS NULL;

-- How long a rule's condition must hold before it opens an alert. The hardware
-- rules flap because they open on the first bad reading; a debounce is what the
-- flapping analyser proposes, and this is where it lands.
CREATE TABLE IF NOT EXISTS alert_rule_config (
    rule       TEXT PRIMARY KEY,
    debounce_s INTEGER NOT NULL DEFAULT 0 CHECK (debounce_s BETWEEN 0 AND 86400),
    enabled    BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO alert_rule_config (rule)
SELECT unnest(ARRAY['queue_overflow','long_wait','detector_fault','comms_loss','battery_power','phase_drift','ai_fallback'])
ON CONFLICT (rule) DO NOTHING;

-- The experiment a suggestion was tested with, so "open the experiment" works.
ALTER TABLE experiments
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'operator'
    CHECK (source IN ('operator', 'agent'));

-- A variant run compares two sets of parameters under the same mode, so a run
-- needs a variant label as well as a mode to be unique.
ALTER TABLE experiment_runs
  ADD COLUMN IF NOT EXISTS variant TEXT NOT NULL DEFAULT '';

ALTER TABLE experiment_runs DROP CONSTRAINT IF EXISTS experiment_runs_experiment_id_mode_key;

CREATE UNIQUE INDEX IF NOT EXISTS idx_experiment_runs_unique
  ON experiment_runs (experiment_id, mode, variant);
