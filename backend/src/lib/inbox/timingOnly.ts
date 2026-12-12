/**
 * Whether an action is only a timing change: greens, limits and the AI's own
 * ranges. Those a maintainer with "Edit timing plans" may approve or decline;
 * everything else stays an administrator's decision.
 */
export function isTimingOnly(action: Record<string, unknown>): boolean {
  const keys = Object.keys(action);
  if (keys.length === 0) return false;
  if (!keys.every((key) => key === 'phases' || key === 'preferredPhase')) return false;
  const phases = action.phases;
  if (phases === undefined) return action.preferredPhase !== undefined;
  if (!Array.isArray(phases)) return false;
  return phases.every((phase) => {
    if (typeof phase !== 'object' || phase === null) return false;
    return Object.keys(phase as Record<string, unknown>).every((key) =>
      ['idx', 'green', 'minGreen', 'maxGreen', 'aiMinGreen', 'aiMaxGreen'].includes(key)
    );
  });
}
