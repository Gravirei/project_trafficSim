-- V022: a control-mode change can be undone like any other AI-applied change.
--
-- Approving a mode suggestion switched the junction through the same command
-- path a person uses, but recorded nothing in ai_applied, so neither the undo
-- nor the emergency stop could put the previous mode back. The parameter list
-- now includes the mode, and the same before/after record is written for it.

ALTER TABLE ai_applied DROP CONSTRAINT IF EXISTS ai_applied_param_check;

ALTER TABLE ai_applied
  ADD CONSTRAINT ai_applied_param_check
  CHECK (param IN ('thru', 'left', 'minGreen', 'maxGreen', 'preferredPhase', 'mode'));
