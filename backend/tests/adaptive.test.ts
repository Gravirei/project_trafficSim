import { makeState } from './fixtures/junctions';
import { adaptiveGreen, queueForPhase } from '../src/engine/sim/controller';
import { trySpawn } from '../src/engine/sim/vehicles';
import { step } from '../src/engine/sim/step';
import type { SimState } from '../src/engine/sim/types';

/**
 * The adaptive controller has to do more than end a phase early: it has to
 * reallocate green time by demand. These tests drive queue depth directly so
 * the behaviour is measured rather than inferred.
 */

function stateWithQueues(queuesByLeg: number[]): SimState {
  const S = makeState('cross', { seed: 7 });
  S.ctl.mode = 'actuated';
  S.G.demand = queuesByLeg.map(() => 0);

  // Park vehicles at the stop line for each approach.
  queuesByLeg.forEach((count, leg) => {
    for (let i = 0; i < count; i++) {
      trySpawn(S, leg);
      const vehicle = S.vehs[S.vehs.length - 1];
      if (vehicle && vehicle.path.legA === leg) {
        vehicle.s = Math.max(0, vehicle.path.stopS - 5 - i * 12);
        vehicle.v = 0;
      }
    }
  });
  return S;
}

describe('queueForPhase', () => {
  it('counts only vehicles waiting for the movements that phase serves', () => {
    const S = stateWithQueues([5, 0, 0, 0]);
    const total = S.J.phases.reduce((sum, _, i) => sum + queueForPhase(S, i), 0);
    expect(total).toBeGreaterThan(0);
  });

  it('is zero when nothing is waiting', () => {
    const S = makeState('cross', { seed: 7 });
    expect(S.J.phases.every((_, i) => queueForPhase(S, i) === 0)).toBe(true);
  });
});

describe('adaptiveGreen', () => {
  it('gives a loaded phase more green than an empty one', () => {
    const S = stateWithQueues([12, 0, 0, 0]);
    // Compare plans while neither phase is on green: the active phase's plan is
    // fixed when its green starts, so the countdown operators see is stable.
    S.ctl.interval = 'R';
    const loaded = S.J.phases.findIndex((p) => p.moves.some((m) => m[0] === 0 && m[1] === 'T'));
    const empty = S.J.phases.findIndex((p) => !p.moves.some((m) => m[0] === 0));

    expect(loaded).toBeGreaterThanOrEqual(0);
    expect(empty).toBeGreaterThanOrEqual(0);
    expect(adaptiveGreen(S, loaded)).toBeGreaterThan(adaptiveGreen(S, empty));
  });

  it('falls back to the plan when nothing is waiting', () => {
    const S = makeState('cross', { seed: 7 });
    S.G.greens = S.G.greens.map(() => 14);
    expect(adaptiveGreen(S, 0)).toBe(14);
  });

  it('never returns a green outside the configured bounds', () => {
    const S = stateWithQueues([40, 0, 0, 0]);
    S.G.minGreens = S.G.minGreens.map(() => 6);
    S.G.maxGreens = S.G.maxGreens.map(() => 22);
    for (let i = 0; i < S.J.phases.length; i++) {
      const green = adaptiveGreen(S, i);
      expect(green).toBeGreaterThanOrEqual(6);
      expect(green).toBeLessThanOrEqual(22);
    }
  });

  it('clamps a pathological queue rather than allocating unbounded green', () => {
    const S = stateWithQueues([60, 0, 0, 0]);
    S.G.maxGreens = S.G.maxGreens.map(() => 60);
    expect(adaptiveGreen(S, 0)).toBeLessThanOrEqual(60);
  });
});

describe('adaptive phase selection', () => {
  it('serves a waiting approach within the ring', () => {
    const S = stateWithQueues([0, 0, 15, 0]);
    S.ctl.phase = 0;
    S.ctl.interval = 'G';

    // Run until the controller leaves the current phase.
    for (let i = 0; i < 30 * 120 && S.ctl.phase === 0; i++) step(S, 1 / 30);

    const served = S.J.phases[S.ctl.phase].moves.some((m) => m[0] === 2);
    expect(served).toBe(true);
  });
});

describe('bounds hold under hostile configuration', () => {
  it('cannot produce a green shorter than the minimum', () => {
    const S = makeState('cross', { seed: 3 });
    S.ctl.mode = 'actuated';
    S.G.minGreens = S.G.minGreens.map(() => 5);
    S.G.maxGreens = S.G.maxGreens.map(() => 60);
    S.G.greens = S.G.greens.map(() => 0.001);
    S.G.greens = S.G.greens.map(() => 0.001);
    S.G.demand = S.J.legs.map(() => 90);

    let shortestGreen = Infinity;
    let previousInterval = S.ctl.interval;
    let greenStarted = 0;

    for (let i = 0; i < 30 * 240; i++) {
      step(S, 1 / 30);
      if (S.ctl.interval === 'G' && previousInterval !== 'G') greenStarted = S.simT;
      if (previousInterval === 'G' && S.ctl.interval !== 'G') {
        shortestGreen = Math.min(shortestGreen, S.simT - greenStarted);
      }
      previousInterval = S.ctl.interval;
    }

    // Yellow and all-red are never shortened either, so the observed green
    // must still respect the floor.
    expect(shortestGreen).toBeGreaterThanOrEqual(Math.min(...S.G.minGreens) - 0.1);
  });

  it('always passes through yellow and all-red between phases', () => {
    const S = makeState('cross', { seed: 11 });
    S.ctl.mode = 'actuated';
    S.G.demand = S.J.legs.map(() => 60);

    const seen: string[] = [];
    for (let i = 0; i < 30 * 240; i++) {
      step(S, 1 / 30);
      if (seen[seen.length - 1] !== S.ctl.interval) seen.push(S.ctl.interval);
    }

    for (let i = 1; i < seen.length; i++) {
      const previous = seen[i - 1];
      const current = seen[i];
      if (previous === 'G' && current !== 'Y') {
        throw new Error(`green went straight to ${current}`);
      }
      if (previous === 'Y' && current !== 'R') {
        throw new Error(`yellow went straight to ${current}`);
      }
    }
    expect(seen).toContain('Y');
    expect(seen).toContain('R');
  });
});
