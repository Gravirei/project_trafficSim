import { io, type Socket } from 'socket.io-client';
import type { JunctionDef, Mode, SimState, Vehicle, Ped } from '@/lib/sim/types';
import { buildPaths } from '@/lib/sim/geometry';

export interface WireSnapshot {
  id: string;
  simT: number;
  mode: Mode;
  phase: number;
  interval: string;
  phaseT: number;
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

export interface WireLog {
  id: string;
  entries: { t: string; tag: string; msg: string }[];
}

export interface Presence {
  userId: number;
  username: string;
  role: string;
}

export interface Lock {
  userId: number;
  username: string;
  expiresAt: number;
}

export interface PresencePayload {
  id: string;
  viewers: Presence[];
  lock: Lock | null;
}

export type DeskCommand =
  | { kind: 'setMode'; mode: Mode }
  | { kind: 'forcePhase'; phase: number }
  | { kind: 'advancePhase' }
  | { kind: 'pedCall'; side: number }
  | { kind: 'preempt'; leg: number }
  | { kind: 'reset' }
  | { kind: 'setTiming'; thru?: number; left?: number; yellow?: number; allred?: number }
  | { kind: 'setDemand'; demand: number[] };

const BASE_URL = process.env.NEXT_PUBLIC_WS_URL ?? 'http://localhost:3001';

/**
 * Decodes the compact vehicle array the server broadcasts. `path` carries only
 * what the renderer reads; the full geometry is rebuilt locally from the
 * junction definition.
 */
function decodeVehicle(row: (number | string)[]): Vehicle {
  const [id, x, y, ang, v, brk, len, w, type, color, legA, laneId, s] = row;
  return {
    id: id as number,
    x: x as number,
    y: y as number,
    ang: ang as number,
    v: v as number,
    brk: brk === 1,
    len: len as number,
    w: w as number,
    type: type as Vehicle['type'],
    color: color as string,
    path: { legA: legA as number } as Vehicle['path'],
    laneId: laneId as number,
    s: s as number,
    mv: 'T',
    desired: 0,
    wait: 0,
    target: 0,
    circAng: null,
  };
}

function decodePed(row: number[]): Ped {
  const [leg, dir, t, off] = row;
  return { leg, dir: dir as 1 | -1, t, off, sp: 1 };
}

/**
 * Assembles the object the canvas renderers expect from a definition and one
 * tick. `night` follows the operator's appearance preference.
 */
const EMPTY_TICK: WireSnapshot = {
  id: '',
  simT: 0,
  mode: 'actuated',
  phase: 0,
  interval: 'G',
  phaseT: 0,
  resting: false,
  pedPending: false,
  pedActive: false,
  pedSide: 0,
  preempt: null,
  vehicles: [],
  peds: [],
  served: 0,
  waitAvg: 0,
  waitMax: 0,
  queues: [],
};

export function toRenderState(
  def: JunctionDef,
  snapshot: WireSnapshot | null,
  paths: ReturnType<typeof buildPaths>,
  night: boolean
): SimState {
  const tick = snapshot ?? EMPTY_TICK;
  return {
    J: def,
    booted: true,
    night,
    paused: false,
    inited: true,
    G: { thru: 0, left: 0, yellow: 0, allred: 0, truck: 0, speed: 1, demand: [] },
    ctl: {
      mode: tick.mode,
      phase: tick.phase,
      interval: tick.interval as SimState['ctl']['interval'],
      t: tick.phaseT,
      resting: tick.resting,
      pedPending: tick.pedPending,
      pedActive: tick.pedActive,
      pedSide: tick.pedSide,
      pedDur: 8,
      preempt: tick.preempt,
    },
    vehs: tick.vehicles.map(decodeVehicle),
    peds: tick.peds.map(decodePed),
    exits: [],
    vid: 0,
    simT: tick.simT,
    sel: null,
    lastHud: 0,
    stats: { served: tick.served, waitSum: 0, waitMax: tick.waitMax },
    logs: [],
    paths: paths.paths,
    mvMap: paths.mvMap,
  };
}

export function createJunctionSocket(token: string): Socket {
  return io(BASE_URL, { auth: { token }, transports: ['websocket'] });
}
