import { io, type Socket } from 'socket.io-client';
import type { Mode } from '@/lib/sim/types';

export interface WireSnapshot {
  id: string;
  simT: number;
  mode: Mode;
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

export interface WireLog {
  id: string;
  entries: {
    t: string;
    tag: string;
    msg: string;
    /** What `msg` says, as a key and its parts, for the console to render. */
    i18n?: { key: string; params?: Record<string, string | number>; text?: string | null };
  }[];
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
  | {
      kind: 'setTiming';
      yellow?: number;
      allred?: number;
      /** The phases this change names; every other phase keeps its values. */
      phases?: Array<{ idx: number; green?: number; minGreen?: number; maxGreen?: number }>;
      /** Deprecated: a through or left green still means every phase of that kind. */
      thru?: number;
      left?: number;
    }
  | { kind: 'setDemand'; demand: number[] };

const BASE_URL = process.env.NEXT_PUBLIC_WS_URL ?? 'http://localhost:3001';

export function createJunctionSocket(token: string): Socket {
  return io(BASE_URL, { auth: { token }, transports: ['websocket'] });
}
