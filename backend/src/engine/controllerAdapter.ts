import type { JunctionDef, Mode } from './sim/types';

/**
 * The seam a real controller plugs into.
 *
 * Everything the desk and the REST routes can do to a junction goes through
 * this interface. The simulator is one implementation; an NTCIP, Modbus or MQTT
 * controller would be another, and no caller would change.
 *
 * The operations are deliberately few. A controller that needed more than these
 * five to run a junction would be a controller this system could not drive.
 */
export interface ControllerState {
  phase: number;
  interval: string;
  mode: Mode;
  phaseElapsed: number;
  queues: number[];
  served: number;
  waitAvg: number;
  waitMax: number;
  preemptActive: boolean;
}

export interface TimingPatch {
  thru?: number;
  left?: number;
  yellow?: number;
  allred?: number;
}

export interface ControllerAdapter {
  readonly junctionId: string;
  readonly definition: JunctionDef;

  getState(): ControllerState;

  setMode(mode: Mode): { ok: true } | { ok: false; reason: string };

  forcePhase(phase: number): { ok: true } | { ok: false; reason: string };

  setTimings(patch: TimingPatch): { ok: true } | { ok: false; reason: string };

  preempt(leg: number): { ok: true } | { ok: false; reason: string };

  /** Ends the current green and moves to the next phase. */
  advancePhase(): { ok: true } | { ok: false; reason: string };

  /** Requests a pedestrian crossing on one approach. */
  pedCall(side: number): { ok: true } | { ok: false; reason: string };

  /** Sets per-approach demand in vehicles per minute. */
  setDemand(demand: number[]): { ok: true } | { ok: false; reason: string };
}
