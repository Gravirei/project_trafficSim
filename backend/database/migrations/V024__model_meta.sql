-- V024: what an operator knows about a model the provider does not describe.
--
-- A Custom provider's /models answers with ids and nothing else, so a call's
-- cost can only be worked out from a list price the operator enters, and the
-- context window can only be one they state. `model_meta` holds that per model
-- id; the provider adapter prices a call from it before falling back to the
-- catalogue or to an estimate.

ALTER TABLE ai_config
  ADD COLUMN IF NOT EXISTS model_meta JSONB NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN ai_config.model_meta IS
  'Per model id: { contextLength, maxOutput, price: { inputPerM, cachedInputPerM, outputPerM, offPeak? }, source }';

-- Which of the four places a decision's cost came from. NULL on rows written
-- before this migration, where it was not recorded.
ALTER TABLE ai_decision
  ADD COLUMN IF NOT EXISTS cost_source TEXT
    CHECK (cost_source IN ('provider', 'list_price', 'catalogue', 'estimate'));
