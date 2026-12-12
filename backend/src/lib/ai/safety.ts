import type { JunctionDef, Mode } from '../../engine/sim/types';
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

/** One phase's part of a proposal: the box the AI wants to tune inside. */
export interface AiPhaseProposal {
  idx: number;
  aiMinGreen?: number;
  aiMaxGreen?: number;
}

/**
 * What the AI layer may propose.
 *
 * It tunes inside the limits people set: a proposal moves the AI's own range
 * for a phase, never the limits themselves and never a fixed green. To go
 * further it has to ask, which is a suggestion for a person.
 */
export interface AiProposal {
  phases?: AiPhaseProposal[];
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

/**
 * The box the AI may tune a phase inside: the limits people set for that
 * phase, narrowed to the AI's own bounds.
 *
 * Null when the two do not overlap — the administrator put the phase's limits
 * outside what the AI may ever use — and the AI then leaves that phase alone.
 */
export function effectiveRange(
  limits: { minGreen: number; maxGreen: number },
  bounds: Bounds
): { min: number; max: number } | null {
  const min = Math.max(limits.minGreen, bounds.minGreenFloor);
  const max = Math.min(limits.maxGreen, bounds.maxGreenCeiling);
  return min < max ? { min, max } : null;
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
  limits: Limits,
  /** The limits people set for each phase, when the caller knows them. */
  phaseLimits?: ReadonlyArray<{ minGreen: number; maxGreen: number }>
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

  // A suggestion may name the phases it changes rather than the whole plan.
  const phaseList = Array.isArray(action.phases)
    ? (action.phases as Array<Record<string, unknown>>)
    : [];
  for (const phase of phaseList) {
    // The AI's own range for a phase sits inside the box the limits people set
    // leave it, never outside the AI's bounds either.
    const idx = typeof phase.idx === 'number' ? phase.idx : -1;
    const human = phaseLimits?.[idx];
    const box = effectiveRange(
      human ?? { minGreen: bounds.minGreenFloor, maxGreen: bounds.maxGreenCeiling },
      bounds
    );
    if (!box) {
      return {
        ok: false,
        text: `phase ${idx + 1}: its limits are outside what the AI may use (${bounds.minGreenFloor}–${bounds.maxGreenCeiling} s)`,
      };
    }
    for (const key of ['aiMinGreen', 'aiMaxGreen'] as const) {
      const value = phase[key];
      if (value === undefined) continue;
      if (typeof value !== 'number' || value < box.min || value > box.max) {
        return { ok: false, text: `${key} ${String(value)} is outside ${box.min}–${box.max} s` };
      }
      notes.push(`${key} ${value} s`);
    }
    for (const key of ['green', 'minGreen', 'maxGreen'] as const) {
      const value = phase[key];
      if (value === undefined) continue;
      const range =
        key === 'green' ? bounds.thruRange : [bounds.minGreenFloor, bounds.maxGreenCeiling];
      if (typeof value !== 'number' || value < range[0] || value > range[1]) {
        return { ok: false, text: `${key} ${String(value)} is outside ${range[0]}–${range[1]} s` };
      }
      notes.push(`${key} ${value} s`);
    }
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

const ALLOWED_KEYS = new Set(['phases', 'preferredPhase', 'reasoning']);

/** What a proposal may never touch, whatever the autonomy level. */
const HUMAN_FIELDS = new Set(['thru', 'left', 'green', 'minGreen', 'maxGreen', 'yellow', 'allred']);

function inRange(value: unknown, range: [number, number]): value is number {
  return (
    typeof value === 'number' && Number.isFinite(value) && value >= range[0] && value <= range[1]
  );
}

export interface ValidationOptions {
  bounds?: Bounds;
  /** The mode the junction is in, for a proposal that depends on it. */
  mode?: Mode;
  /** The limits people set for each phase, so an AI range cannot leave them. */
  phaseLimits?: ReadonlyArray<{ minGreen: number; maxGreen: number }>;
}

/**
 * Validates a model response against the junction it was asked about.
 * `def` is the junction definition, so a phase the junction does not define is
 * rejected rather than clamped into range.
 */
export function validateProposal(
  raw: unknown,
  def: JunctionDef,
  options: ValidationOptions = {}
): Validation {
  const bounds = options.bounds ?? DEFAULT_BOUNDS;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, reason: 'proposal was not an object' };
  }

  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (HUMAN_FIELDS.has(key)) {
      return {
        ok: false,
        reason: `"${key}" is set by people: the AI may only move its own range inside a phase's limits`,
      };
    }
    if (!ALLOWED_KEYS.has(key)) {
      return { ok: false, reason: `unknown field: ${key}` };
    }
  }

  const value: AiProposal = {};

  if (record.phases !== undefined) {
    if (!Array.isArray(record.phases)) return { ok: false, reason: 'phases was not a list' };
    const phases: AiPhaseProposal[] = [];
    for (const entry of record.phases) {
      if (typeof entry !== 'object' || entry === null) {
        return { ok: false, reason: 'a phase entry was not an object' };
      }
      const row = entry as Record<string, unknown>;
      for (const key of Object.keys(row)) {
        if (key === 'idx' || key === 'aiMinGreen' || key === 'aiMaxGreen') continue;
        return {
          ok: false,
          reason: `"${key}" is set by people: a phase entry may only move the AI's own range`,
        };
      }
      const idx = row.idx;
      if (
        typeof idx !== 'number' ||
        !Number.isInteger(idx) ||
        idx < 0 ||
        idx >= def.phases.length
      ) {
        return { ok: false, reason: `phase ${String(idx)} is not one this junction defines` };
      }
      const limits = options.phaseLimits?.[idx];
      const box = effectiveRange(
        limits ?? { minGreen: bounds.minGreenFloor, maxGreen: bounds.maxGreenCeiling },
        bounds
      );
      if (!box) {
        return {
          ok: false,
          reason: `phase ${idx + 1}: its limits (${limits?.minGreen}–${limits?.maxGreen} s) are outside what the AI may use (${bounds.minGreenFloor}–${bounds.maxGreenCeiling} s), so the AI does not tune it`,
        };
      }
      const lo = box.min;
      const hi = box.max;
      const phase: AiPhaseProposal = { idx };

      if (row.aiMinGreen !== undefined) {
        if (!inRange(row.aiMinGreen, [lo, hi])) {
          return {
            ok: false,
            reason: `phase ${idx + 1}: an AI range must sit inside the limits people set, narrowed to the AI's own bounds (${lo}–${hi} s)`,
          };
        }
        phase.aiMinGreen = row.aiMinGreen;
      }
      if (row.aiMaxGreen !== undefined) {
        if (!inRange(row.aiMaxGreen, [lo, hi])) {
          return {
            ok: false,
            reason: `phase ${idx + 1}: an AI range must sit inside the limits people set, narrowed to the AI's own bounds (${lo}–${hi} s)`,
          };
        }
        phase.aiMaxGreen = row.aiMaxGreen;
      }
      if (
        phase.aiMinGreen !== undefined &&
        phase.aiMaxGreen !== undefined &&
        phase.aiMinGreen >= phase.aiMaxGreen
      ) {
        return { ok: false, reason: `phase ${idx + 1}: an AI range must be able to open` };
      }
      phases.push(phase);
    }
    value.phases = phases;
  }

  // The model may prefer a phase, but only one this junction actually defines.
  if (record.preferredPhase !== undefined) {
    const phase = record.preferredPhase;
    if (
      typeof phase !== 'number' ||
      !Number.isInteger(phase) ||
      phase < 0 ||
      phase >= def.phases.length
    ) {
      return { ok: false, reason: 'preferredPhase is not a phase this junction defines' };
    }
    value.preferredPhase = phase;
  }

  if (record.reasoning !== undefined) {
    if (typeof record.reasoning !== 'string') {
      return { ok: false, reason: 'reasoning was not text' };
    }
    value.reasoning = record.reasoning.slice(0, 2000);
  }

  return { ok: true, value };
}
