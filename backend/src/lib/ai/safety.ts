import type { JunctionDef } from '../../engine/sim/types';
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
 */
export function validateProposal(
  raw: unknown,
  def: JunctionDef,
  bounds: Bounds = DEFAULT_BOUNDS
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
