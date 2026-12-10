import { adaptiveGreen, isAdaptive, planDur } from './controller';
import type { Ped, SimState, Vehicle } from './types';

/**
 * The controller's event log is broadcast separately from the tick. It changes
 * a few times a second at most, and re-sending seventy entries on every tick
 * made up most of the payload.
 */
export interface WireLog {
  id: string;
  entries: { t: string; tag: string; msg: string }[];
}

/**
 * Wire format for a junction tick.
 *
 * Vehicles are arrays rather than objects and every float is rounded, because
 * this goes out at a fixed rate to every viewer of a junction. `path` is not
 * sent at all: clients rebuild the geometry from the junction definition, so
 * the tick carries only what actually changes.
 */
const round = (value: number): number => Math.round(value * 10) / 10;

function encodeVehicle(v: Vehicle): (number | string)[] {
  return [
    v.id,
    round(v.x),
    round(v.y),
    round(v.ang),
    round(v.v),
    v.brk ? 1 : 0,
    v.len,
    v.w,
    v.type,
    v.color,
    v.path.legA,
    v.laneId,
    round(v.s),
  ];
}

function encodePed(p: Ped): number[] {
  return [p.leg, p.dir, Math.round(p.t * 1000) / 1000, p.off];
}

export interface WireSnapshot {
  id: string;
  simT: number;
  mode: string;
  phase: number;
  interval: string;
  phaseT: number;
  /** The controller's green limit for every phase, in seconds. */
  plans: number[];
  resting: boolean;
  pedPending: boolean;
  pedActive: boolean;
  pedSide: number;
  preempt: { k: number; evId: number } | null;
  vehicles: (number | string)[][];
  peds: number[][];
  served: number;
  waitAvg: number;
  waitMax: number;
  queues: number[];
}

export function encodeSnapshot(id: string, S: SimState): WireSnapshot {
  const queues = S.J.legs.map(
    (_, leg) => S.vehs.filter((v) => v.path.legA === leg && v.s < v.path.stopS).length
  );

  return {
    id,
    simT: Math.round(S.simT * 100) / 100,
    mode: S.ctl.mode,
    phase: S.ctl.phase,
    interval: S.ctl.interval,
    phaseT: Math.round(S.ctl.t * 100) / 100,
    plans: S.J.phases.map(
      (_, i) => Math.round((isAdaptive(S) ? adaptiveGreen(S, i) : planDur(S, i)) * 10) / 10
    ),
    resting: S.ctl.resting,
    pedPending: S.ctl.pedPending,
    pedActive: S.ctl.pedActive,
    pedSide: S.ctl.pedSide,
    preempt: S.ctl.preempt,
    vehicles: S.vehs.map(encodeVehicle),
    peds: S.peds.map(encodePed),
    served: S.stats.served,
    waitAvg: S.stats.served > 0 ? Math.round((S.stats.waitSum / S.stats.served) * 10) / 10 : 0,
    waitMax: Math.round(S.stats.waitMax * 10) / 10,
    queues,
  };
}
