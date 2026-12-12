-- A notice addressed to one account: something that happened and needs no
-- decision. It never counts as "Needs you"; it is information.
CREATE TABLE IF NOT EXISTS inbox_notice (
    id           BIGSERIAL PRIMARY KEY,
    /** The account this notice is for. */
    recipient_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind         TEXT NOT NULL,
    title        TEXT NOT NULL,
    title_i18n   JSONB,
    body         TEXT NOT NULL DEFAULT '',
    body_i18n    JSONB,
    junction_ids TEXT[] NOT NULL DEFAULT '{}',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    read_at      TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_inbox_notice_recipient
    ON inbox_notice (recipient_id, created_at DESC);

-- What was done about an incident, and who closed it.
ALTER TABLE incident
    ADD COLUMN IF NOT EXISTS closed_by    BIGINT REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS closed_at    TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS closed_note  TEXT;
