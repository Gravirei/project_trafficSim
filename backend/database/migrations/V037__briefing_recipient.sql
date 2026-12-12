-- A briefing written for one account: a maintainer's own zones and shift. A
-- row with no recipient is the network briefing, which administrators read.
ALTER TABLE briefing
    ADD COLUMN IF NOT EXISTS recipient_id BIGINT REFERENCES users(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_briefing_recipient
    ON briefing (recipient_id, created_at DESC);
