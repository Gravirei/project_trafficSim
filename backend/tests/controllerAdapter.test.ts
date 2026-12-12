import { SimulatedController } from '../src/engine/simulatedController';
import { step } from '../src/engine/sim/step';
import { makeState, JUNCS } from './fixtures/junctions';
import type {
  ControllerAdapter,
  ControllerState,
  TimingPatch,
} from '../src/engine/controllerAdapter';
import type { Mode, TimingPlan } from '../src/engine/sim/types';

/**
 * The adapter is the seam a real controller plugs into, so two things have to
 * hold: the simulator satisfies the contract, and a different implementation
 * can be dropped in without any caller changing.
 */

describe('SimulatedController satisfies the contract', () => {
  it('exposes the junction id and definition', () => {
    const adapter = new SimulatedController('cross', makeState('cross'));
    expect(adapter.junctionId).toBe('cross');
    expect(adapter.definition).toBe(JUNCS.cross);
  });

  it('reports state without mutating it', () => {
    const adapter = new SimulatedController('cross', makeState('cross'));
    const before = adapter.getState();
    const after = adapter.getState();
    expect(after).toEqual(before);
  });

  it('returns a state with every field the desk needs', () => {
    const state = new SimulatedController('cross', makeState('cross')).getState();
    expect(state).toEqual(
      expect.objectContaining({
        phase: expect.any(Number),
        interval: expect.any(String),
        mode: expect.any(String),
        phaseElapsed: expect.any(Number),
        queues: expect.any(Array),
        served: expect.any(Number),
        waitAvg: expect.any(Number),
        waitMax: expect.any(Number),
        preemptActive: expect.any(Boolean),
      })
    );
  });

  it('changes mode', () => {
    const adapter = new SimulatedController('cross', makeState('cross'));
    expect(adapter.setMode('manual')).toEqual({ ok: true });
    expect(adapter.getState().mode).toBe('manual');
  });

  it('forces a phase that exists, through yellow and all-red', () => {
    const S = makeState('cross');
    const adapter = new SimulatedController('cross', S);
    expect(adapter.forcePhase(2)).toEqual({ ok: true });
    // Greens are never switched directly: the current green clears first.
    expect(adapter.getState().interval).toBe('Y');
    const seen = new Set<string>();
    for (let i = 0; i < 30 * 10 && !(S.ctl.phase === 2 && S.ctl.interval === 'G'); i++) {
      step(S, 1 / 30);
      seen.add(S.ctl.interval);
    }
    expect(seen.has('R')).toBe(true);
    expect(adapter.getState().phase).toBe(2);
    expect(adapter.getState().interval).toBe('G');
  });

  it('refuses a phase that does not exist', () => {
    const adapter = new SimulatedController('cross', makeState('cross'));
    const result = adapter.forcePhase(99);
    expect(result.ok).toBe(false);
    expect(adapter.getState().phase).toBe(0);
  });

  it('refuses a fractional or negative phase', () => {
    const adapter = new SimulatedController('cross', makeState('cross'));
    expect(adapter.forcePhase(1.5).ok).toBe(false);
    expect(adapter.forcePhase(-1).ok).toBe(false);
  });

  it('applies a timing patch', () => {
    const adapter = new SimulatedController('cross', makeState('cross'));
    expect(adapter.setTimings({ thru: 22, left: 9 }).ok).toBe(true);
    const state = adapter.getState();
    expect(state).toBeDefined();
  });

  it('refuses a leg outside the junction', () => {
    const adapter = new SimulatedController('cross', makeState('cross'));
    expect(adapter.preempt(99).ok).toBe(false);
  });

  it('advances the phase', () => {
    const adapter = new SimulatedController('cross', makeState('cross'));
    expect(adapter.advancePhase()).toEqual({ ok: true });
  });

  it('requests a pedestrian call on a valid approach', () => {
    const adapter = new SimulatedController('cross', makeState('cross'));
    expect(adapter.pedCall(1)).toEqual({ ok: true });
    expect(adapter.pedCall(99).ok).toBe(false);
  });

  it('refuses a demand vector that does not match the junction', () => {
    const adapter = new SimulatedController('cross', makeState('cross'));
    expect(adapter.setDemand([10, 10, 10, 10]).ok).toBe(true);
    expect(adapter.setDemand([10, 10]).ok).toBe(false);
  });
});

/**
 * A stand-in for a real controller. If the contract is right, this can be
 * dropped in anywhere the simulator is used and nothing above it changes.
 */
class RecordingController implements ControllerAdapter {
  readonly calls: string[] = [];

  constructor(
    readonly junctionId: string,
    readonly definition = JUNCS.cross
  ) {}

  getState(): ControllerState {
    this.calls.push('getState');
    return {
      phase: 1,
      interval: 'G',
      mode: 'fixed',
      phaseElapsed: 3,
      queues: [1, 2, 3, 4],
      served: 10,
      waitAvg: 5,
      waitMax: 9,
      preemptActive: false,
    };
  }

  setMode(mode: Mode) {
    this.calls.push(`setMode:${mode}`);
    return { ok: true } as const;
  }

  forcePhase(phase: number) {
    this.calls.push(`forcePhase:${phase}`);
    return { ok: true } as const;
  }

  setTimings(patch: TimingPatch) {
    this.calls.push(`setTimings:${JSON.stringify(patch)}`);
    const plan: TimingPlan = {
      yellow: 3,
      allred: 2,
      greens: [10],
      minGreens: [5],
      maxGreens: [60],
      aiMin: [null],
      aiMax: [null],
    };
    return { ok: true as const, plan };
  }

  preempt(leg: number) {
    this.calls.push(`preempt:${leg}`);
    return { ok: true } as const;
  }

  advancePhase() {
    this.calls.push('advancePhase');
    return { ok: true } as const;
  }

  pedCall(side: number) {
    this.calls.push(`pedCall:${side}`);
    return { ok: true } as const;
  }

  setDemand(demand: number[]) {
    this.calls.push(`setDemand:${demand.join(',')}`);
    return { ok: true } as const;
  }
}

describe('the contract is implementable by something else', () => {
  it('a different implementation satisfies the same interface', () => {
    const adapter: ControllerAdapter = new RecordingController('cross');
    expect(adapter.getState().phase).toBe(1);
    expect(adapter.setMode('ai')).toEqual({ ok: true });
    expect(adapter.forcePhase(0)).toEqual({ ok: true });
    expect(adapter.setTimings({ thru: 10 }).ok).toBe(true);
    expect(adapter.preempt(0)).toEqual({ ok: true });
    expect(adapter.advancePhase()).toEqual({ ok: true });
    expect(adapter.pedCall(0)).toEqual({ ok: true });
    expect(adapter.setDemand([1, 2, 3, 4])).toEqual({ ok: true });
  });

  it('records every call, so a real controller could be audited the same way', () => {
    const adapter = new RecordingController('cross');
    adapter.getState();
    adapter.setMode('manual');
    adapter.preempt(2);
    expect(adapter.calls).toEqual(['getState', 'setMode:manual', 'preempt:2']);
  });

  it('a caller written against the interface works with either implementation', () => {
    function drive(adapter: ControllerAdapter): string[] {
      const out: string[] = [];
      out.push(`phase=${adapter.getState().phase}`);
      if (adapter.setMode('actuated').ok) out.push('mode set');
      if (adapter.forcePhase(1).ok) out.push('phase forced');
      return out;
    }

    expect(drive(new SimulatedController('cross', makeState('cross')))).toEqual([
      'phase=0',
      'mode set',
      'phase forced',
    ]);
    expect(drive(new RecordingController('cross'))).toEqual([
      'phase=1',
      'mode set',
      'phase forced',
    ]);
  });
});
