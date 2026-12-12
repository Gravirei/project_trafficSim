import type { JunctionDef, Mode, SimState } from './sim/types';
import { logEvent, preemptFor, requestPhase, termGreen } from './sim/controller';
import { timingRefusal } from './sim/constants';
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

  setTimings(patch: TimingPatch): { ok: true } | { ok: false; reason: string } {
    // The one place a timing plan is written, so no caller — REST, the socket,
    // the desk or the AI — can put a value the controller would refuse.
    const refusal = timingRefusal(patch);
    if (refusal) return { ok: false, reason: refusal };

    const G = this.state.G;
    if (patch.thru !== undefined) G.thru = patch.thru;
    if (patch.left !== undefined) G.left = patch.left;
    if (patch.yellow !== undefined) G.yellow = patch.yellow;
    if (patch.allred !== undefined) G.allred = patch.allred;
    return { ok: true };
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
