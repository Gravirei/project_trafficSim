import type { PhaseMove } from './suggest';

/**
 * What a plan does to the traffic it serves, by Webster's method.
 *
 * The same arithmetic the junction desk runs in the browser, so the card the
 * assistant builds and the estimate the desk shows agree. Past capacity
 * Webster's delay has no answer, which is why the wait is Infinity there
 * rather than a figure.
 */

/** Vehicles per second one lane discharges at saturation. */
export const SATURATION = 0.8;
/** Past three minutes the estimate is a number nobody should act on. */
export const CAPACITY_WAIT = 180;

export interface PlanValues {
  yellow: number;
  allred: number;
  greens: number[];
  minGreens: number[];
  maxGreens: number[];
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

export function cycleLength(plan: PlanValues): number {
  return plan.greens.reduce((total, green) => total + green + plan.yellow + plan.allred, 0);
}

/** `moves[phase]` is what that phase serves, as the suggestion measured it. */
export function estimate(plan: PlanValues, moves: PhaseMove[][]): Estimate {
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
