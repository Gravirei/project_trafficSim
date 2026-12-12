import { buildPaths } from './geometry';
import { DEFAULT_DEMAND, DEFAULT_DURATIONS, DEFAULT_GREEN_BOUNDS } from './constants';
import { mulberry } from './helpers';
import type { JunctionDef, Rng, SimState } from './types';

export interface SimOptions {
  /** Fixed-mode green per phase; a phase left out takes its kind's default. */
  greens?: number[];
  minGreens?: number[];
  maxGreens?: number[];
  aiMin?: (number | null)[];
  aiMax?: (number | null)[];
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

  const phases = J.phases.map((phase) =>
    phase.dur === 'left' ? DEFAULT_DURATIONS.left : DEFAULT_DURATIONS.thru
  );
  const greens = J.phases.map((_, i) => options.greens?.[i] ?? phases[i]);
  const minGreens = J.phases.map((_, i) => options.minGreens?.[i] ?? DEFAULT_GREEN_BOUNDS.minGreen);
  const maxGreens = J.phases.map((_, i) => options.maxGreens?.[i] ?? DEFAULT_GREEN_BOUNDS.maxGreen);
  const aiMin = J.phases.map((_, i) => options.aiMin?.[i] ?? null);
  const aiMax = J.phases.map((_, i) => options.aiMax?.[i] ?? null);

  return {
    rng,
    blindLegs: new Set<number>(),
    J,
    booted: true,
    night: false,
    paused: false,
    inited: true,
    G: {
      greens,
      minGreens,
      maxGreens,
      aiMin,
      aiMax,
      pending: null,
      yellow: options.yellow,
      allred: options.allred,
      truck: options.truck,
      speed: 1,
      demand: J.legs.map((_, i) => options.demand[i % options.demand.length] ?? DEFAULT_DEMAND[0]),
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
      plan: greens[0] ?? DEFAULT_DURATIONS.thru,
      gap: 0,
      request: null,
      callSince: J.phases.map(() => null),
      cycleLength: 0,
      watchdogTrips: 0,
      cycles: 0,
      maxOuts: 0,
      greensByPhase: J.phases.map(() => 0),
      maxOutsByPhase: J.phases.map(() => 0),
      windowStart: 0,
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
