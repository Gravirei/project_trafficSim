/**
 * Simulation constants.
 *
 * Ported from the client engine. Junction definitions are deliberately absent:
 * the server loads them from `junction_def`, so adding a junction is a data
 * change rather than a code change.
 */

import { RAD } from './helpers';

export { RAD };

/** Logical world units for the simulation canvas. */
export const SP = 510;
export const SZ = 900;

/** Vehicle colour palette. */
export const PALETTE = [
  '#cdd2d6',
  '#aeb4ba',
  '#7c828a',
  '#3c4148',
  '#8f3b3b',
  '#33523f',
  '#2f4a63',
  '#dad7cf',
  '#5d4668',
  '#27343d',
];

/** Truck colour palette. */
export const TRUCKC = ['#8e9299', '#5d6167', '#7a6a53', '#a8a396', '#4a4e55'];

/** Default timing plan, used when a junction has no `phase_durations` row. */
export const DEFAULT_DURATIONS = {
  thru: 14,
  left: 7,
  yellow: 3,
  allred: 2,
  truck: 12,
};

/**
 * What a timing plan may hold, in seconds.
 *
 * Below these a clearance interval is shorter than a driver can react to and a
 * green is over before a queue has started to move; above them one approach
 * holds the junction while the others starve. Every path that can set a
 * timing — REST, the socket, the desk, the AI — is checked against this one
 * constant, and the controller refuses what falls outside it.
 */
export const TIMING_LIMITS = {
  thru: { min: 7, max: 120 },
  left: { min: 5, max: 60 },
  yellow: { min: 3, max: 6 },
  allred: { min: 1, max: 4 },
  /** The shortest and longest green adaptive control may give one phase. */
  range: { min: 5, max: 60 },
} as const;

export type TimingKey = 'thru' | 'left' | 'yellow' | 'allred';
export type PhaseKind = 'thru' | 'left';

/** One phase of a plan, as a command names it. */
export interface PhaseTimingInput {
  idx: number;
  green?: number;
  minGreen?: number;
  maxGreen?: number;
}

/** Why one phase's part of a plan is refused, or null when it is inside. */
export function phaseTimingRefusal(
  phase: Omit<PhaseTimingInput, 'idx'>,
  kind: PhaseKind
): string | null {
  const { green, minGreen, maxGreen } = phase;
  if (green !== undefined) {
    const { min, max } = TIMING_LIMITS[kind];
    if (!Number.isFinite(green) || green < min || green > max) {
      return `a ${kind} phase's green must be between ${min} and ${max} s; got ${String(green)}`;
    }
  }
  const range = TIMING_LIMITS.range;
  for (const [name, value] of [
    ['shortest green', minGreen],
    ['longest green', maxGreen],
  ] as const) {
    if (value === undefined) continue;
    if (!Number.isFinite(value) || value < range.min || value > range.max) {
      return `a phase's ${name} must be between ${range.min} and ${range.max} s; got ${String(value)}`;
    }
  }
  if (minGreen !== undefined && maxGreen !== undefined && minGreen >= maxGreen) {
    return 'a phase must be able to give more than its shortest green';
  }
  return null;
}

/**
 * Why a whole plan is refused, or null when every value is inside the limits.
 *
 * `kinds` is the junction's phase kinds in order, so a green is checked against
 * the limit for the kind of phase it belongs to.
 */
export function planRefusal(
  plan: { yellow?: number; allred?: number; phases?: readonly PhaseTimingInput[] },
  kinds: readonly PhaseKind[]
): string | null {
  const clearance = timingRefusal({ yellow: plan.yellow, allred: plan.allred });
  if (clearance) return clearance;

  for (const phase of plan.phases ?? []) {
    const kind = kinds[phase.idx];
    if (!kind) return `this junction has no phase ${phase.idx + 1}`;
    const refusal = phaseTimingRefusal(phase, kind);
    if (refusal) return `phase ${phase.idx + 1}: ${refusal}`;
  }
  return null;
}

/** The reason a timing patch was refused, or null when every value is inside. */
export function timingRefusal(patch: Partial<Record<TimingKey, number>>): string | null {
  for (const key of Object.keys(patch) as TimingKey[]) {
    const limits = TIMING_LIMITS[key];
    // A field that is not part of a flat timing patch is not this function's
    // to judge: a plan's phases go through planRefusal instead.
    if (!limits) continue;
    const value = patch[key];
    if (value === undefined) continue;
    if (!Number.isFinite(value) || value < limits.min || value > limits.max) {
      return `${key} must be between ${limits.min} and ${limits.max} s; got ${String(value)}`;
    }
  }
  return null;
}

/**
 * Default per-approach demand. The unit is historical: the arrival rate is
 * demand / 150 vehicles per second (20 -> 0.13 veh/s, about 480 veh/h). The
 * UI labels it "veh/min", which it is not; changing the unit needs a data
 * migration of stored experiment profiles, so it is tracked separately.
 *
 * 20 is within what a single-lane Rajshahi junction can carry: a lane
 * discharges about 0.8 veh/s, and only one approach moves at a time under
 * split phasing. The old default of 40 (about 960 veh/h on every approach)
 * exceeded that physical capacity, so queues grew under any controller.
 * The live simulator uses the first entry for every approach.
 */
export const DEFAULT_DEMAND = [20, 18, 22, 15];

/** Arrival rate in vehicles per second for a demand setting. */
export const arrivalRate = (demand: number): number => demand / 150;

/**
 * Signal control parameters, following actuated (NEMA) and adaptive
 * (SCATS / cyclic max-pressure) practice. See controller.ts for how each is used.
 */
export const CONTROL = {
  /** Gap-out: seconds with no vehicle detected before a green may end early. */
  passage: 3,
  /** Discharge headway of a standing queue, seconds per vehicle per lane (measured in this sim: 1.21–1.27 s). */
  satHeadway: 1.25,
  /** Start-up lost time per green, seconds. */
  startLoss: 2,
  /** Bounds on the adaptive cycle length, seconds. */
  cycleMin: 40,
  cycleMax: 120,
  /** Highest total flow ratio the cycle formula is allowed to see. */
  maxFlowRatio: 0.9,
  /** Smoothing window of the arrival-rate estimate, seconds. */
  rateWindow: 120,
  /** Length of the detection zone before the stop line, world units. */
  detectZone: 230,
  /** Weight the AI's preferred phase gets on its green. */
  preferWeight: 1.2,
} as const;

/**
 * Vehicle mix. Sizes are the demo's, scaled from its 480-unit scene to the
 * 900-unit world. `share` is the probability a spawned vehicle is of this type;
 * the emergency vehicle is never spawned at random, only by preemption.
 */
export const VEHICLE_SPECS = {
  car: { len: 30, w: 14, share: 0.46, accel: 55, des: 55, colors: PALETTE },
  cng: { len: 21, w: 13, share: 0.3, accel: 45, des: 48, colors: ['#3fbf6a'] },
  bus: { len: 68, w: 17, share: 0.1, accel: 32, des: 42, colors: ['#e9b949'] },
  truck: { len: 47, w: 16, share: 0.08, accel: 36, des: 44, colors: TRUCKC },
  bike: { len: 14, w: 6, share: 0.06, accel: 70, des: 62, colors: PALETTE },
  EV: { len: 34, w: 15, share: 0, accel: 75, des: 88, colors: ['#f2efe8'] },
} as const;

/** Order the spawn shares are drawn in. */
export const SPAWN_ORDER = ['car', 'cng', 'bus', 'truck', 'bike'] as const;

/** Bumper-to-bumper distance a follower keeps from the vehicle ahead. */
export const FOLLOW_GAP = 5 * (900 / 480);

/** Minimum clear distance behind the last vehicle in a lane before one may enter. */
export const SPAWN_SPACING = 7 * (900 / 480);

/** The controller's own green bounds, before any operator or AI change. */
export const DEFAULT_GREEN_BOUNDS = { minGreen: 5, maxGreen: 60 } as const;
