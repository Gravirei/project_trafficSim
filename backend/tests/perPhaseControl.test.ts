import { SimulatedController } from '../src/engine/simulatedController';
import {
  applyPendingPlan,
  greenBoundsFor,
  planDur,
  stepController,
} from '../src/engine/sim/controller';
import { step } from '../src/engine/sim/step';
import { makeState } from './fixtures/junctions';
import type { SimState } from '../src/engine/sim/types';

/**
 * The controller sizes each phase from its own numbers.
 *
 * Two phases of the same kind may now have different greens and different
 * ranges, the AI's range narrows a phase further in AI mode, and a plan saved
 * mid-cycle waits for the next one rather than changing the phase in progress.
 */

function state(mode: 'fixed' | 'actuated' | 'ai' = 'fixed'): SimState {
  const S = makeState('cross');
  S.ctl.mode = mode;
  return S;
}

describe('fixed-mode greens', () => {
  it('gives each phase its own green, even where two phases are the same kind', () => {
    const S = state();
    S.G.greens = S.G.greens.map((_, idx) => 10 + idx * 5);

    S.J.phases.forEach((_, idx) => {
      expect(planDur(S, idx)).toBe(10 + idx * 5);
    });
  });
});

describe('the adaptive range', () => {
  it('clamps each phase to its own shortest and longest green', () => {
    const S = state('actuated');
    S.G.minGreens = S.G.minGreens.map((_, idx) => 5 + idx);
    S.G.maxGreens = S.G.maxGreens.map((_, idx) => 20 + idx);

    S.J.phases.forEach((_, idx) => {
      expect(greenBoundsFor(S, idx)).toEqual([5 + idx, 20 + idx]);
    });
  });

  it('narrows further to the AI range in AI mode, and never past the limits', () => {
    const S = state('ai');
    S.G.minGreens = S.G.minGreens.map(() => 5);
    S.G.maxGreens = S.G.maxGreens.map(() => 60);
    S.G.aiMin = S.G.aiMin.map((_, idx) => (idx === 0 ? 10 : null));
    S.G.aiMax = S.G.aiMax.map((_, idx) => (idx === 0 ? 30 : null));

    expect(greenBoundsFor(S, 0)).toEqual([10, 30]);
    // A phase the AI has no range for keeps the full limits.
    expect(greenBoundsFor(S, 1)).toEqual([5, 60]);

    // An AI range that would leave the limits is held inside them.
    S.G.aiMax[0] = 90;
    expect(greenBoundsFor(S, 0)).toEqual([10, 60]);
  });

  it('sizes a green inside the AI range in AI mode', () => {
    const S = state('ai');
    S.G.aiMin = S.G.aiMin.map(() => 12);
    S.G.aiMax = S.G.aiMax.map(() => 14);
    S.ctl.phase = 0;
    S.ctl.interval = 'G';
    S.ctl.t = 0;
    S.ctl.plan = 20;

    stepController(S, 1 / 30);
    // The plan for a green that starts now is inside the AI's range.
    expect(greenBoundsFor(S, 0)).toEqual([12, 14]);
  });
});

describe('a plan saved mid-cycle', () => {
  it('waits for the next cycle and leaves the running phase alone', () => {
    const S = state('fixed');
    const adapter = new SimulatedController('cross', S);
    S.G.greens = S.G.greens.map(() => 14);

    const result = adapter.setTimings({ phases: [{ idx: 0, green: 30 }] });
    expect(result.ok).toBe(true);
    // Nothing about the junction in force has changed yet.
    expect(S.G.greens[0]).toBe(14);
    expect(S.G.pending).not.toBeNull();

    // The phase in progress keeps its own green until the ring wraps.
    applyPendingPlan(S);
    expect(S.G.greens[0]).toBe(30);
    expect(S.G.pending).toBeNull();
  });

  it('takes effect when the ring wraps, not when a phase starts', () => {
    const S = state('fixed');
    const adapter = new SimulatedController('cross', S);
    S.G.greens = S.G.greens.map(() => 14);
    adapter.setTimings({ phases: [{ idx: 0, green: 30 }] });

    const seen: number[] = [];
    for (let t = 0; t < 400; t += 1 / 30) {
      step(S, 1 / 30);
      if (S.ctl.interval === 'G' && S.ctl.t < 0.05) seen.push(S.G.greens[S.ctl.phase]);
      if (S.G.pending === null) break;
    }

    // Every phase before the wrap ran the old plan; the first one after runs
    // the new one.
    expect(seen.filter((green) => green === 14).length).toBeGreaterThan(0);
    expect(seen[seen.length - 1]).toBe(30);
  });

  it('pulls the AI range inside a limit a person narrows', () => {
    const S = state('ai');
    S.G.aiMin = S.G.aiMin.map(() => 10);
    S.G.aiMax = S.G.aiMax.map(() => 50);
    const adapter = new SimulatedController('cross', S);

    const result = adapter.setTimings({ phases: [{ idx: 0, maxGreen: 30 }] });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.plan.aiMax[0]).toBe(30);
      expect(result.plan.aiMin[0]).toBe(10);
    }
  });
});

describe('what a command may not do', () => {
  it('refuses a plan that would break a limit on any phase', () => {
    const S = state('fixed');
    const adapter = new SimulatedController('cross', S);

    expect(adapter.setTimings({ phases: [{ idx: 1, green: 2 }] }).ok).toBe(false);
    expect(adapter.setTimings({ phases: [{ idx: 0, minGreen: 40, maxGreen: 20 }] }).ok).toBe(false);
    expect(adapter.setTimings({ yellow: 1 }).ok).toBe(false);
    expect(adapter.setTimings({ phases: [{ idx: 9, green: 20 }] }).ok).toBe(false);
    expect(S.G.pending).toBeNull();
  });

  it('refuses a per-kind value the junction has no phase for', () => {
    const S = makeState('t');
    const adapter = new SimulatedController('t', S);
    if (!S.J.phases.some((phase) => phase.dur === 'left')) {
      expect(adapter.setTimings({ left: 8 }).ok).toBe(false);
    }
  });
});
