/**
 * Safety and liveness properties of the signal controller.
 *
 * The controller must never show two greens without yellow and all-red
 * between them, never starve a waiting phase, never strand a vehicle in the
 * box, and never lose an arriving vehicle. These run the real simulator
 * (arrivals, vehicles and controller together) rather than the controller in
 * isolation, because the gridlock this suite was written after (5e5f5a1) only
 * appeared from the interaction of the three.
 */

import { JUNCTION_IDS, makeState } from '../fixtures/junctions';
import { step } from '../../src/engine/sim/step';
import { maxWait, requestPhase, stepController, termGreen } from '../../src/engine/sim/controller';
import { makeVeh } from '../../src/engine/sim/vehicles';
import { buildPhases } from '../../src/engine/sim/phasePlan';
import { SimulatedController } from '../../src/engine/simulatedController';
import type { Mode, SimState } from '../../src/engine/sim/types';

const DT = 1 / 30;

interface RunStats {
  clearanceViolations: number;
  maxCallWait: number;
  stuckInBox: number;
  greens: number[];
}

/** Runs the sim and checks the safety properties on every tick. */
function run(S: SimState, seconds: number): RunStats {
  let lastGreen = S.ctl.interval === 'G' ? S.ctl.phase : -1;
  let sawY = false;
  let sawR = false;
  const stats: RunStats = { clearanceViolations: 0, maxCallWait: 0, stuckInBox: 0, greens: [] };
  for (let t = 0; t < seconds; t += DT) {
    step(S, DT);
    const ctl = S.ctl;
    if (ctl.interval === 'Y') sawY = true;
    if (ctl.interval === 'R') sawR = true;
    if (ctl.interval === 'G') {
      if (ctl.phase !== lastGreen) {
        if (lastGreen !== -1 && !(sawY && sawR)) stats.clearanceViolations++;
        stats.greens.push(ctl.phase);
        lastGreen = ctl.phase;
      }
      sawY = false;
      sawR = false;
    }
    for (const since of ctl.callSince) {
      if (since !== null) stats.maxCallWait = Math.max(stats.maxCallWait, S.simT - since);
    }
  }
  stats.stuckInBox = S.vehs.filter(
    (v) => v.s > v.path.stopS && v.s < v.path.clearS && v.stall > 20
  ).length;
  return stats;
}

describe('signal controller safety properties', () => {
  const modes: Mode[] = ['actuated', 'ai', 'fixed'];
  for (const id of JUNCTION_IDS) {
    for (const mode of modes) {
      for (const scale of [0.5, 1.5]) {
        it(`${id} · ${mode} · demand ×${scale}: clearance, no starvation, box clear`, () => {
          const S = makeState(id, { seed: 5 });
          S.ctl.mode = mode;
          S.G.demand = S.G.demand.map((d) => d * scale);
          const stats = run(S, 600);
          expect(stats.clearanceViolations).toBe(0);
          expect(S.ctl.watchdogTrips).toBe(0);
          expect(stats.maxCallWait).toBeLessThanOrEqual(maxWait(S));
          expect(stats.stuckInBox).toBe(0);
          // every phase of the junction is served at least once in 10 minutes
          expect(new Set(stats.greens).size).toBe(S.J.phases.length);
        });
      }
    }
  }
});

describe('fixed ring order', () => {
  it('serves phases in ring order when every phase is busy', () => {
    const S = makeState('cross', { seed: 3 });
    S.G.demand = S.G.demand.map(() => 60);
    const { greens } = run(S, 600);
    const n = S.J.phases.length;
    for (let i = 1; i < greens.length; i++) {
      expect(greens[i]).toBe((greens[i - 1] + 1) % n);
    }
  });

  it('serves a lone waiting vehicle while every other approach is saturated', () => {
    const S = makeState('cross', { seed: 3 });
    // heavy through traffic north and south, nothing else
    S.G.demand = [120, 0, 120, 0];
    S.J.moveW = { L: 0, T: 1, R: 0, '*': 0 };
    run(S, 120);
    // one vehicle turning from the west, which only the W/E phases serve
    const v = makeVeh(S, 1, 2, 'L', 'car');
    v.s = v.path.stopS - 40;
    S.vehs.push(v);
    const target = S.J.phases.findIndex((p) => p.moves.some((m) => m[0] === 1 && m[1] === 'L'));
    let waited = 0;
    while (!(S.ctl.interval === 'G' && S.ctl.phase === target) && waited < maxWait(S) + 1) {
      step(S, DT);
      waited += DT;
    }
    expect(S.ctl.phase).toBe(target);
    expect(waited).toBeLessThanOrEqual(maxWait(S));
  });
});

describe('operator commands keep the clearance intervals', () => {
  it('a forced phase goes through yellow and all-red', () => {
    const S = makeState('cross', { seed: 1 });
    requestPhase(S, 2);
    expect(S.ctl.interval).toBe('Y');
    const stats = run(S, 15);
    expect(stats.clearanceViolations).toBe(0);
    expect(S.ctl.phase).toBe(2);
  });

  it('advance phase does not cut a yellow short', () => {
    const S = makeState('cross', { seed: 1 });
    const adapter = new SimulatedController('cross', S);
    termGreen(S);
    stepController(S, 0.5);
    adapter.advancePhase();
    expect(S.ctl.interval).toBe('Y');
  });
});

describe('detector failure', () => {
  it('puts the blind approach on recall instead of gapping out', () => {
    const S = makeState('cross', { seed: 1 });
    S.ctl.mode = 'actuated';
    S.vehs = [];
    S.G.demand = S.G.demand.map(() => 0);
    S.blindLegs.add(0);
    S.ctl.phase = S.J.phases.findIndex((p) => p.moves.some((m) => m[0] === 0));
    S.ctl.plan = 20;
    S.ctl.t = 0;
    // another phase is waiting, so only recall keeps this green running
    const v = makeVeh(S, 1, 3, 'T', 'car');
    v.s = v.path.stopS - 30;
    v.v = 0;
    S.vehs.push(v);
    for (let t = 0; t < 15; t += 0.5) stepController(S, 0.5);
    expect(S.ctl.interval).toBe('G');
  });
});

describe('arrivals', () => {
  // Approach 2 of the 't' fixture has all its movements in one phase, so its
  // discharge is not limited by a turning vehicle blocking the shared lane.
  it('holds arrivals upstream while the entry is blocked and releases them later', () => {
    const S = makeState('t', { seed: 2 });
    S.G.demand = [0, 0, 60];
    S.ctl.mode = 'manual';
    // red for approach 2: hold a phase that does not serve it
    S.ctl.phase = S.J.phases.findIndex((p) => !p.moves.some((m) => m[0] === 2));
    run(S, 300);
    const held = S.pending[2];
    expect(held).toBeGreaterThan(0);
    S.ctl.mode = 'actuated';
    const before = S.vid;
    run(S, 600);
    expect(S.vid - before).toBeGreaterThanOrEqual(held);
    expect(S.pending[2]).toBeLessThan(held);
  });

  it('is a Poisson process: exponential inter-arrival times', () => {
    const S = makeState('t', { seed: 9 });
    S.G.demand = [0, 0, 20];
    const times: number[] = [];
    let last = S.vid;
    for (let t = 0; t < 3600; t += DT) {
      step(S, DT);
      if (S.vid !== last) {
        times.push(S.simT);
        last = S.vid;
      }
    }
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const sd = Math.sqrt(gaps.reduce((a, b) => a + (b - mean) ** 2, 0) / gaps.length);
    // rate 20/150 veh/s → mean gap 7.5 s; an exponential has CV = 1
    expect(mean).toBeGreaterThan(6);
    expect(mean).toBeLessThan(9);
    expect(sd / mean).toBeGreaterThan(0.85);
    expect(sd / mean).toBeLessThan(1.15);
  });
});

describe('phase plans', () => {
  it('gives single-lane junctions one phase per approach serving all its movements', () => {
    const phases = buildPhases([0, 90, 180, 270], ['N', 'E', 'S', 'W'], 34);
    expect(phases).toHaveLength(4);
    phases.forEach((p, i) => {
      expect(new Set(p.moves.map((m) => m[0]))).toEqual(new Set([i]));
      expect(p.moves.map((m) => m[1]).sort()).toEqual(['L', 'R', 'T']);
    });
  });

  it('keeps paired through/left and protected right phases on two-lane junctions', () => {
    const phases = buildPhases([0, 90, 180, 270], ['N', 'E', 'S', 'W'], 68);
    expect(phases.map((p) => p.name)).toEqual([
      'N · S THROUGH + LEFT',
      'N · S RIGHT',
      'E · W THROUGH + LEFT',
      'E · W RIGHT',
    ]);
  });

  it('serves every movement of a junction in exactly one phase', () => {
    for (const hw of [34, 68]) {
      const phases = buildPhases([20, 54, 211], ['N', 'NE', 'SW'], hw);
      const moves = phases.flatMap((p) => p.moves.map((m) => `${m[0]}${m[1]}`));
      expect(new Set(moves).size).toBe(moves.length);
    }
  });
});
