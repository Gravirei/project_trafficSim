-- Stage 5 — AI configuration, decisions and spend.

-- Provider configuration. Exactly one row; the key is write-only and is never
-- returned by any endpoint.
CREATE TABLE IF NOT EXISTS ai_config (
    id                SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    enabled           BOOLEAN NOT NULL DEFAULT FALSE,
    base_url          TEXT    NOT NULL DEFAULT 'https://api.openai.com/v1',
    model             TEXT    NOT NULL DEFAULT 'gpt-4o-mini',
    api_key           TEXT,
    review_interval_s INTEGER NOT NULL DEFAULT 300 CHECK (review_interval_s BETWEEN 60 AND 86400),
    daily_cap_usd     NUMERIC(8,2) NOT NULL DEFAULT 5.00 CHECK (daily_cap_usd > 0),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO ai_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- One row per model review. `input_state` is what the model saw, so any
-- decision can be replayed and challenged.
CREATE TABLE IF NOT EXISTS ai_decision (
    id             BIGSERIAL PRIMARY KEY,
    junction_id    TEXT NOT NULL REFERENCES junction_def(id) ON DELETE CASCADE,
    decided_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    input_state    JSONB NOT NULL,
    proposed       JSONB,
    applied        JSONB,
    accepted       BOOLEAN NOT NULL,
    reject_reason  TEXT,
    reasoning      TEXT,
    prompt_tokens  INTEGER,
    output_tokens  INTEGER,
    cost_usd       NUMERIC(10,6) NOT NULL DEFAULT 0,
    latency_ms     INTEGER
);

CREATE INDEX IF NOT EXISTS idx_ai_decision_junction ON ai_decision(junction_id, decided_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_decision_time ON ai_decision(decided_at DESC);

-- Spend is summed from ai_decision, so the cap is enforced against what was
-- actually spent rather than a counter that could drift.
CREATE OR REPLACE VIEW ai_spend_today AS
SELECT COALESCE(SUM(cost_usd), 0)::numeric(10,6) AS spent_usd,
       COUNT(*) AS reviews
  FROM ai_decision
 WHERE decided_at >= date_trunc('day', NOW());
