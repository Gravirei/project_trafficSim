/**
 * How long a junction may sit in manual mode with nobody at it.
 *
 * In manual mode the operator holds the phase and the starvation watchdog does
 * not run, so a junction left there serves one approach for as long as it is
 * forgotten — a simulation had an approach waiting 313 s. These two values are
 * the whole guard: warn after the first, hand the junction back to adaptive
 * control after the second.
 *
 * They are read from the environment, so they are changed where the deployment
 * is configured rather than by an operator in the console. The revert can
 * never be earlier than the warning.
 */

function minutes(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 1 ? value : fallback;
}

export const MANUAL_IDLE_WARN_MIN = minutes('MANUAL_IDLE_WARN_MIN', 5);

export const MANUAL_IDLE_REVERT_MIN = Math.max(
  minutes('MANUAL_IDLE_REVERT_MIN', 10),
  MANUAL_IDLE_WARN_MIN + 1
);
