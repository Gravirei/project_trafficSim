-- V033: a maintainer may be allowed to edit timing plans.
--
-- The permission is granted per person — no template carries it — because
-- changing a plan is not part of a role but a decision an admin makes about
-- one maintainer. Everything else about it behaves like the other permissions:
-- zone scope still decides which junctions it reaches.

ALTER TABLE maintainer_permission
  DROP CONSTRAINT IF EXISTS maintainer_permission_perm_check;

ALTER TABLE maintainer_permission
  ADD CONSTRAINT maintainer_permission_perm_check
  CHECK (perm IN ('control', 'mode', 'manual', 'preempt', 'timing'));
