import type { JunctionDef, Mode, SimState, TimingPlan } from './sim/types';
import { logEvent, preemptFor, requestPhase, termGreen } from './sim/controller';
import { planRefusal } from './sim/constants';
import type { ControllerAdapter, ControllerState, TimingPatch } from './controllerAdapter';

/**
 * The simulator behind the controller contract.
 *
 * This is the implementation that ships. A real controller would implement the
 * same interface and translate each call into a protocol message; nothing above
 * this file would change.
 */
export class SimulatedController implements ControllerAdapter {
  constructor(
    readonly junctionId: string,
    private readonly state: SimState
  ) {}

  get definition(): JunctionDef {
    return this.state.J;
  }

  getState(): ControllerState {
    const S = this.state;
    return {
      phase: S.ctl.phase,
      interval: S.ctl.interval,
      mode: S.ctl.mode,
      phaseElapsed: S.ctl.t,
      queues: S.J.legs.map(
        (_, leg) => S.vehs.filter((v) => v.path.legA === leg && v.s < v.path.stopS).length
      ),
      served: S.stats.served,
      waitAvg: S.stats.served > 0 ? S.stats.waitSum / S.stats.served : 0,
      waitMax: S.stats.waitMax,
      preemptActive: S.ctl.preempt !== null,
    };
  }

  setMode(mode: Mode): { ok: true } | { ok: false; reason: string } {
    const previous = this.state.ctl.mode;
    this.state.ctl.mode = mode;
    if (mode !== previous) {
      logEvent(
        this.state,
        'mode',
        `MODE CHANGED — ${previous.toUpperCase()} → ${mode.toUpperCase()}`
      );
    }
    return { ok: true };
  }

  forcePhase(phase: number): { ok: true } | { ok: false; reason: string } {
    if (!Number.isInteger(phase) || phase < 0 || phase >= this.state.J.phases.length) {
      return { ok: false, reason: 'phase out of range' };
    }
    // Served after the normal yellow and all-red; greens are never switched directly.
    requestPhase(this.state, phase);
    return { ok: true };
  }

  setTimings(patch: TimingPatch): { ok: true; plan: TimingPlan } | { ok: false; reason: string } {
    // The one place a plan is built, so no caller — REST, the socket, the desk
    // or the AI — can put a value the controller would refuse.
    const S = this.state;
    const G = S.G;
    const kinds = S.J.phases.map((phase) => phase.dur);

    const next: TimingPlan = {
      yellow: patch.yellow ?? G.yellow,
      allred: patch.allred ?? G.allred,
      greens: [...G.greens],
      minGreens: [...G.minGreens],
      maxGreens: [...G.maxGreens],
      aiMin: [...G.aiMin],
      aiMax: [...G.aiMax],
    };

    // The deprecated per-kind greens mean every phase of that kind, and a
    // junction with no phase of that kind is told rather than silently
    // changing nothing.
    for (const kind of ['thru', 'left'] as const) {
      const value = patch[kind];
      if (value === undefined) continue;
      const indices = kinds
        .map((phaseKind, idx) => (phaseKind === kind ? idx : -1))
        .filter((idx) => idx >= 0);
      if (indices.length === 0) {
        return { ok: false, reason: `this junction has no ${kind} phase` };
      }
      for (const idx of indices) next.greens[idx] = value;
    }
    for (const phase of patch.phases ?? []) {
      if (!Number.isInteger(phase.idx) || phase.idx < 0 || phase.idx >= kinds.length) {
        return { ok: false, reason: `this junction has no phase ${phase.idx + 1}` };
      }
      if (phase.green !== undefined) next.greens[phase.idx] = phase.green;
      if (phase.minGreen !== undefined) next.minGreens[phase.idx] = phase.minGreen;
      if (phase.maxGreen !== undefined) next.maxGreens[phase.idx] = phase.maxGreen;
    }

    // The whole resulting plan is checked, not just what the command named.
    const refusal = planRefusal(
      {
        yellow: next.yellow,
        allred: next.allred,
        phases: kinds.map((_, idx) => ({
          idx,
          green: next.greens[idx],
          minGreen: next.minGreens[idx],
          maxGreen: next.maxGreens[idx],
        })),
      },
      kinds
    );
    if (refusal) return { ok: false, reason: refusal };

    // A limit narrowed past the AI's range pulls it inside, from the next cycle.
    for (const [idx] of kinds.entries()) {
      const lo = next.aiMin[idx];
      const hi = next.aiMax[idx];
      if (lo === null || hi === null) continue;
      const pulledLo = Math.max(lo, next.minGreens[idx]);
      const pulledHi = Math.min(hi, next.maxGreens[idx]);
      next.aiMin[idx] = pulledLo < pulledHi ? pulledLo : next.minGreens[idx];
      next.aiMax[idx] = pulledLo < pulledHi ? pulledHi : next.maxGreens[idx];
    }

    G.pending = next;
    return { ok: true, plan: next };
  }

  preempt(leg: number): { ok: true } | { ok: false; reason: string } {
    if (!Number.isInteger(leg) || leg < 0 || leg >= this.state.J.legs.length) {
      return { ok: false, reason: 'leg out of range' };
    }
    if (this.state.ctl.preempt) {
      return { ok: false, reason: 'preemption already active' };
    }
    preemptFor(this.state, leg);
    return { ok: true };
  }

  advancePhase(): { ok: true } | { ok: false; reason: string } {
    // Ends the current green. A yellow, all-red or walk already running is
    // never cut short: those are the clearance intervals.
    if (this.state.ctl.interval === 'G') termGreen(this.state);
    return { ok: true };
  }

  pedCall(side: number): { ok: true } | { ok: false; reason: string } {
    if (!Number.isInteger(side) || side < 0 || side >= this.state.J.legs.length) {
      return { ok: false, reason: 'side out of range' };
    }
    this.state.ctl.pedPending = true;
    this.state.ctl.pedSide = side;
    return { ok: true };
  }

  setDemand(demand: number[]): { ok: true } | { ok: false; reason: string } {
    if (demand.length !== this.state.J.legs.length) {
      return { ok: false, reason: 'demand must have one entry per approach' };
    }
    this.state.G.demand = demand.map((d) => Math.max(0, Math.min(120, d)));
    return { ok: true };
  }
}
