-- V026: actions the assistant proposes and a person approves.
--
-- The model never applies anything. A write tool validates its arguments and
-- writes one of these rows; the server builds the preview from real data, and
-- the change happens only when the person who owns the action approves it.
--
-- `params` is what the model asked for, `preview` is what the server made of
-- it. `result` holds what the approval produced, with secrets left out: an
-- invite link or a temporary password goes to the approving client and is
-- never written here.

CREATE TABLE IF NOT EXISTS ai_action (
    id              BIGSERIAL PRIMARY KEY,
    conversation_id BIGINT REFERENCES ai_conversation(id) ON DELETE CASCADE,
    user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL,
    level           SMALLINT NOT NULL CHECK (level BETWEEN 0 AND 3),
    params          JSONB NOT NULL DEFAULT '{}'::jsonb,
    preview         JSONB NOT NULL DEFAULT '{}'::jsonb,
    status          TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'executed', 'cancelled', 'expired', 'failed', 'undone')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at      TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '15 minutes',
    decided_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
    decided_at      TIMESTAMPTZ,
    result          JSONB,
    undo            JSONB,
    undone_at       TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ai_action_conversation
  ON ai_action (conversation_id, id);
CREATE INDEX IF NOT EXISTS idx_ai_action_user
  ON ai_action (user_id, created_at DESC);

COMMENT ON COLUMN ai_action.level IS
  '0 read, 1 one click, 2 type to confirm, 3 never (no action is ever stored at 3).';
COMMENT ON COLUMN ai_action.undo IS
  'What the approval changed, in the shape its undo needs. Secrets never appear here.';

-- Whether the assistant may make changes from chat at all. Off means no write
-- tools are offered to the model.
UPDATE ai_config
   SET capabilities = capabilities || '{"chatActions": true}'::jsonb
 WHERE NOT (capabilities ? 'chatActions');
