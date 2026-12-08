-- Stage 5 follow-up — the spend cap needs sub-cent precision.
--
-- NUMERIC(8,2) rounds any cap below a cent to zero, which makes a very small
-- cap indistinguishable from "no cap". Reviews cost fractions of a cent, so the
-- cap has to be able to express that.
--
-- ai_spend_today reads ai_decision.cost_usd, so the view is dropped and
-- recreated around the type change.

DROP VIEW IF EXISTS ai_spend_today;

ALTER TABLE ai_config
  ALTER COLUMN daily_cap_usd TYPE NUMERIC(12,6);

ALTER TABLE ai_decision
  ALTER COLUMN cost_usd TYPE NUMERIC(12,6);

CREATE OR REPLACE VIEW ai_spend_today AS
SELECT COALESCE(SUM(cost_usd), 0)::numeric(12,6) AS spent_usd,
       COUNT(*) AS reviews
  FROM ai_decision
 WHERE decided_at >= date_trunc('day', NOW());
