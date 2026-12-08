-- Stage 6 — field devices and the alert engine.
--
-- One cabinet per junction, modelled by the device simulator. Fleet health
-- reads these rows, so nothing on screen is a literal in the frontend.

CREATE TABLE IF NOT EXISTS devices (
    junction_id     TEXT PRIMARY KEY REFERENCES junction_def(id) ON DELETE CASCADE,
    cabinet_id      TEXT NOT NULL,
    firmware        TEXT NOT NULL DEFAULT 'v4.2.1',
    comms_state     TEXT NOT NULL DEFAULT 'online'
                    CHECK (comms_state IN ('online', 'degraded', 'offline')),
    power_state     TEXT NOT NULL DEFAULT 'mains'
                    CHECK (power_state IN ('mains', 'battery')),
    last_heartbeat  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS detectors (
    junction_id  TEXT NOT NULL REFERENCES junction_def(id) ON DELETE CASCADE,
    leg          INTEGER NOT NULL,
    state        TEXT NOT NULL DEFAULT 'ok' CHECK (state IN ('ok', 'fault')),
    changed_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (junction_id, leg)
);

-- Alerts are raised by rules over real telemetry, not by a list.
CREATE TABLE IF NOT EXISTS alerts (
    id              BIGSERIAL PRIMARY KEY,
    junction_id     TEXT NOT NULL REFERENCES junction_def(id) ON DELETE CASCADE,
    rule            TEXT NOT NULL,
    severity        TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
    title           TEXT NOT NULL,
    detail          TEXT,
    state           TEXT NOT NULL DEFAULT 'open'
                    CHECK (state IN ('open', 'acknowledged', 'resolved')),
    opened_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    acknowledged_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    acknowledged_at TIMESTAMPTZ,
    ack_note        TEXT,
    resolved_at     TIMESTAMPTZ
);

-- A rule may only have one live alert per junction at a time; the partial
-- index is what makes "raise or update" a single statement.
CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_live_rule
    ON alerts (junction_id, rule) WHERE state <> 'resolved';

CREATE INDEX IF NOT EXISTS idx_alerts_state ON alerts(state, opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_alerts_junction ON alerts(junction_id, opened_at DESC);
