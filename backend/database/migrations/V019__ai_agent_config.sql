-- V019: the AI agent's configuration, safety limits and emergency stop.
--
-- `enabled` becomes `autonomy`: the AI was either on or off, and "on" meant it
-- could change timings by itself. That is no longer a boolean — in `suggest`
-- nothing changes until a person approves it, and in `auto` only the actions
-- the administrator marked Auto are applied, inside the limits below.
--
-- The API key is encrypted at rest. The old plain column is kept as
-- `api_key_legacy` only until the server has moved it into `api_key_enc` on
-- its next start; nothing reads it after that.

ALTER TABLE ai_config
  ADD COLUMN IF NOT EXISTS autonomy      TEXT NOT NULL DEFAULT 'off'
    CHECK (autonomy IN ('off', 'suggest', 'auto')),
  ADD COLUMN IF NOT EXISTS action_policy JSONB NOT NULL DEFAULT
    '{"timing":"suggest","prefer":"suggest","wo":"suggest","mode":"off","wave":"off","rule":"off"}'::jsonb,
  ADD COLUMN IF NOT EXISTS capabilities  JSONB NOT NULL DEFAULT
    '{"orb":true,"review":true,"incidents":true,"brief":true,"test":true,"wave":false}'::jsonb,
  ADD COLUMN IF NOT EXISTS limits        JSONB NOT NULL DEFAULT
    '{"minFloor":5,"maxCeil":60,"stepPct":20,"cooldownMin":15,"aiModeMax":8}'::jsonb,
  ADD COLUMN IF NOT EXISTS junction_scope TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS privacy       JSONB NOT NULL DEFAULT
    '{"hist":true,"alerts":true,"names":true}'::jsonb,
  ADD COLUMN IF NOT EXISTS warn_pct      INTEGER NOT NULL DEFAULT 80
    CHECK (warn_pct BETWEEN 1 AND 100),
  ADD COLUMN IF NOT EXISTS max_tokens    INTEGER NOT NULL DEFAULT 600
    CHECK (max_tokens BETWEEN 64 AND 8192),
  ADD COLUMN IF NOT EXISTS fallback_model TEXT,
  ADD COLUMN IF NOT EXISTS provider      TEXT NOT NULL DEFAULT 'openai'
    CHECK (provider IN ('openai', 'openrouter', 'ollama', 'custom')),
  ADD COLUMN IF NOT EXISTS api_key_enc   TEXT;

-- A junction the AI was switched on for under the old boolean keeps working:
-- it becomes "suggest", never "auto".
UPDATE ai_config SET autonomy = 'suggest' WHERE enabled AND autonomy = 'off';

ALTER TABLE ai_config DROP COLUMN IF EXISTS enabled;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_name = 'ai_config' AND column_name = 'api_key'
  ) THEN
    ALTER TABLE ai_config RENAME COLUMN api_key TO api_key_legacy;
  END IF;
END $$;

COMMENT ON COLUMN ai_config.api_key_enc IS
  'AES-256-GCM ciphertext, base64(iv).tag.ciphertext. Never returned by any endpoint.';
COMMENT ON COLUMN ai_config.api_key_legacy IS
  'Pre-V019 plaintext key, cleared on the next server start once it has been encrypted.';
COMMENT ON COLUMN ai_config.limits IS
  'Operator limits. The server validates them against hard bounds it will not let the config exceed.';

-- Every parameter the AI layer has applied, so the emergency stop and undo can
-- put it back. `before` is what the junction had; `undone_at` is set when it
-- has been reverted.
CREATE TABLE IF NOT EXISTS ai_applied (
  id           BIGSERIAL PRIMARY KEY,
  junction_id  TEXT NOT NULL REFERENCES junction_def(id) ON DELETE CASCADE,
  param        TEXT NOT NULL
               CHECK (param IN ('thru', 'left', 'minGreen', 'maxGreen', 'preferredPhase')),
  before       JSONB,
  after        JSONB NOT NULL,
  /** The value the AI is walking towards; the steps in between are applied
      one per cooldown. */
  target       JSONB,
  decision_id  BIGINT REFERENCES ai_decision(id) ON DELETE SET NULL,
  applied_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  undone_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ai_applied_open
  ON ai_applied (junction_id, applied_at DESC) WHERE undone_at IS NULL;
