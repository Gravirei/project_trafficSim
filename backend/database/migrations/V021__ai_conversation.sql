-- V021: the assistant's conversations.
--
-- A conversation belongs to one account and is only ever read by that account.
-- Messages keep the tool calls that produced them and the suggestion ids the
-- turn created, so a reopened conversation can still show what the answer was
-- based on.

CREATE TABLE IF NOT EXISTS ai_conversation (
    id         BIGSERIAL PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title      TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_conversation_user
  ON ai_conversation (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS ai_message (
    id              BIGSERIAL PRIMARY KEY,
    conversation_id BIGINT NOT NULL REFERENCES ai_conversation(id) ON DELETE CASCADE,
    role            TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content         TEXT NOT NULL DEFAULT '',
    /** What the turn called: [{ "name": "get_junction_state", "args": {...}, "ok": true }]. */
    tool_calls      JSONB NOT NULL DEFAULT '[]'::jsonb,
    /** Suggestion ids the turn created; the panel renders these as proposal cards. */
    proposals       JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_message_conversation
  ON ai_message (conversation_id, id);

-- An assistant answer is not always about one junction: "what needs my
-- attention" is about the network. The decision trail therefore has to be able
-- to hold a row with no junction, which the original NOT NULL refused — and
-- which also broke approving a suggestion that touches no junction at all,
-- such as an alert-rule debounce.
ALTER TABLE ai_decision ALTER COLUMN junction_id DROP NOT NULL;

-- Whether the configured model can call tools, as the last connection test
-- found. Small local models often cannot, and the assistant reads the context
-- itself and makes a single call when they cannot.
ALTER TABLE ai_config
  ADD COLUMN IF NOT EXISTS tools_supported BOOLEAN NOT NULL DEFAULT TRUE;
