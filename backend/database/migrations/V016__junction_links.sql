-- Rajshahi network — the street links between junctions.
--
-- The console map colours real roads between junctions rather than straight
-- stubs drawn at each junction's leg angles, so the seed derives these rows
-- from OpenStreetMap before it discards the source data.
--
-- `b_id` is NULL for a stub: a walk that left a junction and reached no other
-- junction within 900 m, cut to 170 m.

CREATE TABLE IF NOT EXISTS junction_link (
    id         SERIAL PRIMARY KEY,
    a_id       TEXT NOT NULL REFERENCES junction_def(id) ON DELETE CASCADE,
    a_leg      INTEGER NOT NULL,
    b_id       TEXT NULL REFERENCES junction_def(id) ON DELETE CASCADE,
    b_leg      INTEGER NULL,
    road       TEXT,
    length_m   INTEGER,
    coords     JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS junction_link_a_idx ON junction_link (a_id);
CREATE INDEX IF NOT EXISTS junction_link_b_idx ON junction_link (b_id);
