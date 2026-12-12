import type { ApiTimingMove } from '@/lib/api/types';
import type { TimingValues } from './plan';

/**
 * What a plan does to the traffic it serves, by Webster's method.
 *
 * The flows and lanes are the ones the API measured; only the plan changes
 * here, so the same numbers describe the plan in force, a draft and the
 * suggestion from traffic. Past capacity Webster's delay has no answer, which
 * is why the wait is reported as over capacity rather than as a figure.
 */

/** Vehicles per second one lane discharges at saturation; mirrors the backend. */
export const SATURATION = 0.8;
/** Past three minutes the estimate is a number nobody should act on. */
export const CAPACITY_WAIT = 180;

export interface Segment {
  kind: 'green' | 'yellow' | 'allred';
  seconds: number;
  phase: number;
}

export interface PhaseEstimate {
  idx: number;
  green: number;
  /** Vehicles arriving divided by vehicles the green can serve, busiest movement. */
  load: number;
  /** Vehicles per hour the green can serve on that movement. */
  capacity: number;
}

export interface Estimate {
  cycle: number;
  /** Seconds, or Infinity when a movement is over capacity. */
  wait: number;
  phases: PhaseEstimate[];
  worst: PhaseEstimate;
}

export function segments(plan: TimingValues): Segment[] {
  return plan.greens.flatMap((green, phase) => [
    { kind: 'green' as const, seconds: green, phase },
    { kind: 'yellow' as const, seconds: plan.yellow, phase },
    { kind: 'allred' as const, seconds: plan.allred, phase },
  ]);
}

export function cycleLength(plan: TimingValues): number {
  return segments(plan).reduce((total, segment) => total + segment.seconds, 0);
}

/** `moves[phase]` is what that phase serves, as the API measured it. */
export function estimate(plan: TimingValues, moves: ApiTimingMove[][]): Estimate {
  const cycle = cycleLength(plan);
  let arrivals = 0;
  let weighted = 0;
  let over = false;

  const phases = plan.greens.map((green, idx) => {
    const share = cycle > 0 ? green / cycle : 0;
    let worst: PhaseEstimate = { idx, green, load: 0, capacity: 0 };
    for (const move of moves[idx] ?? []) {
      const capacity = move.lanes * SATURATION * 3600 * share;
      const load = capacity > 0 ? move.flow / capacity : move.flow > 0 ? Infinity : 0;
      if (load > worst.load) worst = { idx, green, load, capacity };
      if (move.flow <= 0) continue;
      const delay =
        load >= 1
          ? Infinity
          : (0.5 * cycle * (1 - share) ** 2) / (1 - share * load) +
            (load * load) / (2 * (move.flow / 3600) * (1 - load));
      arrivals += move.flow;
      weighted += delay * move.flow;
      if (load >= 1) over = true;
    }
    return worst;
  });

  const wait = over ? Infinity : arrivals === 0 ? 0 : weighted / arrivals;
  const worst = phases.reduce((a, b) => (b.load > a.load ? b : a), {
    idx: 0,
    green: 0,
    load: 0,
    capacity: 0,
  });
  return { cycle, wait, phases, worst };
}

export type WaitText = { kind: 'over' } | { kind: 'near' } | { kind: 'seconds'; seconds: number };

export function waitText(wait: number): WaitText {
  if (wait === Infinity) return { kind: 'over' };
  if (wait > CAPACITY_WAIT) return { kind: 'near' };
  return { kind: 'seconds', seconds: Math.round(wait) };
}

export type Delta =
  { kind: 'same' } | { kind: 'near' } | { kind: 'within' } | { kind: 'percent'; percent: number };

/** How a wait moved from one plan to another. */
export function waitDelta(from: number, to: number): Delta {
  if (from === to) return { kind: 'same' };
  if (to === Infinity || to > CAPACITY_WAIT) {
    return from > CAPACITY_WAIT ? { kind: 'same' } : { kind: 'near' };
  }
  if (from === Infinity || from > CAPACITY_WAIT) return { kind: 'within' };
  return { kind: 'percent', percent: ((to - from) / from) * 100 };
}

/** How a plain figure moved; used for the cycle and for the busiest load. */
export function figureDelta(from: number, to: number): Delta {
  if (from === to) return { kind: 'same' };
  return { kind: 'percent', percent: ((to - from) / from) * 100 };
}
