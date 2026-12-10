import { buildPaths } from './geometry';
import { DEFAULT_DEMAND, DEFAULT_DURATIONS, DEFAULT_GREEN_BOUNDS } from './constants';
import { mulberry } from './helpers';
import type { JunctionDef, Rng, SimState } from './types';

export interface SimOptions {
  thru: number;
  left: number;
  yellow: number;
  allred: number;
  truck: number;
  demand: number[];
  seed: number;
}

/**
 * Builds the state for one junction. `seed` fixes the random source, so two
 * runs with the same seed and the same demand produce the same traffic — which
 * is what makes a control-mode comparison meaningful.
 */
export function createSimState(J: JunctionDef, options: SimOptions): SimState {
  const { paths, mvMap } = buildPaths(J);
  const rng: Rng = mulberry(options.seed);

  return {
    rng,
    blindLegs: new Set<number>(),
    J,
    booted: true,
    night: false,
    paused: false,
    inited: true,
    G: {
      thru: options.thru,
      left: options.left,
      yellow: options.yellow,
      allred: options.allred,
      truck: options.truck,
      speed: 1,
      demand: J.legs.map((_, i) => options.demand[i % options.demand.length] ?? DEFAULT_DEMAND[0]),
      minGreen: DEFAULT_GREEN_BOUNDS.minGreen,
      maxGreen: DEFAULT_GREEN_BOUNDS.maxGreen,
      preferredPhase: null,
    },
    ctl: {
      mode: 'actuated',
      phase: 0,
      interval: 'G',
      t: 0,
      resting: false,
      pedPending: false,
      pedActive: false,
      pedSide: 0,
      pedDur: 8,
      preempt: null,
      plan: options.thru,
      gap: 0,
      request: null,
      callSince: J.phases.map(() => null),
      cycleLength: 0,
      watchdogTrips: 0,
      cycles: 0,
      maxOuts: 0,
    },
    vehs: [],
    peds: [],
    exits: [],
    vid: 1,
    simT: 0,
    sel: null,
    lastHud: 0,
    stats: { served: 0, waitSum: 0, waitMax: 0 },
    logs: [],
    paths,
    mvMap,
    arrRate: J.legs.map(() => 0),
    pending: J.legs.map(() => 0),
  };
}

export { DEFAULT_DURATIONS };
