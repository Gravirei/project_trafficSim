import type { JunctionDef, Mode, TimingPlan } from './sim/types';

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

/** One phase of a plan, as a command names it. */
export interface PhasePatch {
  idx: number;
  green?: number;
  minGreen?: number;
  maxGreen?: number;
}

export interface TimingPatch {
  yellow?: number;
  allred?: number;
  /** The phases this command changes; every other phase keeps its values. */
  phases?: PhasePatch[];
  /**
   * Deprecated: a through or left green still means every phase of that kind,
   * so old callers keep working while they are moved to `phases`.
   */
  thru?: number;
  left?: number;
}

export interface ControllerAdapter {
  readonly junctionId: string;
  readonly definition: JunctionDef;

  getState(): ControllerState;

  setMode(mode: Mode): { ok: true } | { ok: false; reason: string };

  forcePhase(phase: number): { ok: true } | { ok: false; reason: string };

  /** Saves a plan for the next cycle; nothing about the running one changes. */
  setTimings(patch: TimingPatch): { ok: true; plan: TimingPlan } | { ok: false; reason: string };

  preempt(leg: number): { ok: true } | { ok: false; reason: string };

  /** Ends the current green and moves to the next phase. */
  advancePhase(): { ok: true } | { ok: false; reason: string };

  /** Requests a pedestrian crossing on one approach. */
  pedCall(side: number): { ok: true } | { ok: false; reason: string };

  /** Sets per-approach demand in vehicles per minute. */
  setDemand(demand: number[]): { ok: true } | { ok: false; reason: string };
}
