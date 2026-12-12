import type { JunctionDef, Mode } from '../../engine/sim/types';
import { modeIsAdaptive } from '../../engine/sim/controller';
import { TIMING_LIMITS } from '../../engine/sim/constants';
import { boundsFromLimits, planSteps, type Limits } from './agentConfig';

export { boundsFromLimits, planSteps };
export type { Limits };

/**
 * The safety envelope.
 *
 * Everything the model is allowed to change passes through here, and the checks
 * are on the model's answer rather than on its prompt. A prompt injection
 * cannot widen these bounds, because nothing the model says is applied without
 * passing this function.
 *
 * The model may only adjust timing parameters and express a phase preference.
 * It cannot add a movement, serve conflicting movements, shorten a clearance
 * interval, or reach a phase the junction does not define.
 */

export interface AiProposal {
  thru?: number;
  left?: number;
  minGreen?: number;
  maxGreen?: number;
  preferredPhase?: number;
  reasoning?: string;
}

export interface Bounds {
  /** Hard limits the controller itself enforces, independent of the model. */
  minGreenFloor: number;
  maxGreenCeiling: number;
  thruRange: [number, number];
  leftRange: [number, number];
}

export const DEFAULT_BOUNDS: Bounds = {
  minGreenFloor: 5,
  maxGreenCeiling: 60,
  thruRange: [TIMING_LIMITS.thru.min, 60],
  leftRange: [TIMING_LIMITS.left.min, 30],
};

/**
 * Minutes still to wait before this junction may be changed again. A zero
 * result means the cooldown has passed, or nothing has ever been applied.
 */
export function cooldownRemaining(
  lastAppliedAt: Date | null,
  cooldownMin: number,
  now: Date = new Date()
): number {
  if (!lastAppliedAt) return 0;
  const elapsedMin = (now.getTime() - lastAppliedAt.getTime()) / 60_000;
  return Math.max(0, cooldownMin - elapsedMin);
}

/** Whether one more junction may be put into AI mode. */
export function aiModeAllowed(currentCount: number, aiModeMax: number): boolean {
  return currentCount < aiModeMax;
}

/** What an approval would do, checked against the configured limits. */
export function safetyCheck(
  action: Record<string, unknown>,
  limits: Limits
): { ok: boolean; text: string } {
  const bounds = boundsFromLimits(limits);
  const notes: string[] = [];

  for (const key of ['thru', 'left', 'minGreen', 'maxGreen'] as const) {
    const value = action[key];
    if (value === undefined) continue;
    const range = key === 'left' ? bounds.leftRange : bounds.thruRange;
    if (typeof value !== 'number' || value < range[0] || value > range[1]) {
      return { ok: false, text: `${key} ${String(value)} is outside ${range[0]}–${range[1]} s` };
    }
    notes.push(`${key} ${value} s`);
  }

  if (action.wave !== undefined) {
    return {
      ok: true,
      text: 'Corridor offsets only — no signal timing is touched, and nothing is applied until coordinated control exists.',
    };
  }

  if (action.mode !== undefined) {
    notes.push('mode change only — no timing values touched');
  }
  if (action.rule !== undefined) {
    notes.push('alert-rule change only — no signal timing touched');
  }
  if (action.debounceS !== undefined) {
    notes.push(`debounce ${String(action.debounceS)} s`);
  }

  return {
    ok: true,
    text:
      notes.length > 0
        ? `${notes.join(', ')}; inside the configured limits.`
        : 'No parameters to check.',
  };
}

export type Validation = { ok: true; value: AiProposal } | { ok: false; reason: string };

const ALLOWED_KEYS = new Set([
  'thru',
  'left',
  'minGreen',
  'maxGreen',
  'preferredPhase',
  'reasoning',
]);

function inRange(value: unknown, range: [number, number]): value is number {
  return (
    typeof value === 'number' && Number.isFinite(value) && value >= range[0] && value <= range[1]
  );
}

/**
 * Validates a model response against the junction it was asked about.
 * `def` is the junction definition, so a phase the junction does not define is
 * rejected rather than clamped into range.
 *
 * `mode` matters: under adaptive or AI control the green comes from the
 * measured flow and the fixed-time plan is only a fallback before any flow has
 * been measured, so a change to thru or left would be a change to nothing.
 */
export function validateProposal(
  raw: unknown,
  def: JunctionDef,
  bounds: Bounds = DEFAULT_BOUNDS,
  mode?: Mode
): Validation {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, reason: 'proposal was not an object' };
  }

  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!ALLOWED_KEYS.has(key)) {
      return { ok: false, reason: `unknown field: ${key}` };
    }
  }

  if (
    mode !== undefined &&
    modeIsAdaptive(mode) &&
    (record.thru !== undefined || record.left !== undefined)
  ) {
    return {
      ok: false,
      reason:
        'thru and left have no effect under adaptive or AI control; propose minGreen, maxGreen or preferredPhase instead',
    };
  }

  const value: AiProposal = {};

  if (record.thru !== undefined) {
    if (!inRange(record.thru, bounds.thruRange)) {
      return { ok: false, reason: `thru outside ${bounds.thruRange[0]}-${bounds.thruRange[1]}` };
    }
    value.thru = record.thru;
  }

  if (record.left !== undefined) {
    if (!inRange(record.left, bounds.leftRange)) {
      return { ok: false, reason: `left outside ${bounds.leftRange[0]}-${bounds.leftRange[1]}` };
    }
    value.left = record.left;
  }

  if (record.minGreen !== undefined) {
    if (!inRange(record.minGreen, [bounds.minGreenFloor, bounds.maxGreenCeiling])) {
      return {
        ok: false,
        reason: `minGreen outside ${bounds.minGreenFloor}-${bounds.maxGreenCeiling}`,
      };
    }
    value.minGreen = record.minGreen;
  }

  if (record.maxGreen !== undefined) {
    if (!inRange(record.maxGreen, [bounds.minGreenFloor, bounds.maxGreenCeiling])) {
      return {
        ok: false,
        reason: `maxGreen outside ${bounds.minGreenFloor}-${bounds.maxGreenCeiling}`,
      };
    }
    value.maxGreen = record.maxGreen;
  }

  // The model may prefer a phase, but only one this junction actually defines.
  if (record.preferredPhase !== undefined) {
    const phase = record.preferredPhase;
    if (
      !Number.isInteger(phase) ||
      (phase as number) < 0 ||
      (phase as number) >= def.phases.length
    ) {
      return { ok: false, reason: `preferredPhase is not one of ${def.phases.length} phases` };
    }
    value.preferredPhase = phase as number;
  }

  if (record.reasoning !== undefined) {
    if (typeof record.reasoning !== 'string') {
      return { ok: false, reason: 'reasoning was not a string' };
    }
    value.reasoning = record.reasoning.slice(0, 2000);
  }

  // A minimum above the maximum would let the controller hold a phase forever.
  const minGreen = value.minGreen ?? bounds.minGreenFloor;
  const maxGreen = value.maxGreen ?? bounds.maxGreenCeiling;
  if (minGreen > maxGreen) {
    return { ok: false, reason: 'minGreen exceeds maxGreen' };
  }

  return { ok: true, value };
}
