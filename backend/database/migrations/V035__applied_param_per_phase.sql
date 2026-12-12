-- V035: the AI layer now records what it applied per phase.
--
-- An applied change is named by the parameter and the phase it belongs to —
-- `aiMax:2` is the AI's longest green for phase 3 — so an undo can put back
-- exactly what it changed. The limits people set are never in this table,
-- because the AI can never change them.

ALTER TABLE ai_applied
  DROP CONSTRAINT IF EXISTS ai_applied_param_check;

ALTER TABLE ai_applied
  ADD CONSTRAINT ai_applied_param_check CHECK (
    param IN (
      'thru',
      'left',
      'minGreen',
      'maxGreen',
      'preferredPhase',
      'mode',
      'green',
      'aiMin',
      'aiMax'
    )
    OR param ~ '^(green|minGreen|maxGreen|aiMin|aiMax):[0-9]+$'
  );
