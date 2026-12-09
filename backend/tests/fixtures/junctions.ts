import type { JunctionDef as DbJunctionDef } from '../../src/models/junction.model';
import { toSimDef } from '../../src/engine/sim/defs';
import { createSimState, type SimOptions } from '../../src/engine/sim/state';
import type { JunctionDef, SimState } from '../../src/engine/sim/types';

/**
 * Junction fixtures for the engine tests, in the shape the database stores
 * them. Going through `toSimDef` means the tests exercise the same conversion
 * the server uses, not a hand-built simulation shape.
 */
const CROSS_PHASES = [
  {
    name: 'N–S THROUGH',
    short: 'NS·T',
    dur: 'thru' as const,
    moves: [
      [2, 'T'],
      [2, 'R'],
      [0, 'T'],
      [0, 'R'],
    ] as [number, string][],
  },
  {
    name: 'N–S LEFT',
    short: 'NS·L',
    dur: 'left' as const,
    moves: [
      [2, 'L'],
      [0, 'L'],
    ] as [number, string][],
  },
  {
    name: 'E–W THROUGH',
    short: 'EW·T',
    dur: 'thru' as const,
    moves: [
      [1, 'T'],
      [1, 'R'],
      [3, 'T'],
      [3, 'R'],
    ] as [number, string][],
  },
  {
    name: 'E–W LEFT',
    short: 'EW·L',
    dur: 'left' as const,
    moves: [
      [1, 'L'],
      [3, 'L'],
    ] as [number, string][],
  },
];

const T_PHASES = [
  {
    name: 'S–N THROUGH',
    short: 'THRU',
    dur: 'thru' as const,
    moves: [
      [0, 'T'],
      [2, 'T'],
      [2, 'R'],
    ] as [number, string][],
  },
  {
    name: 'S LEFT · W RIGHT',
    short: 'S·L',
    dur: 'left' as const,
    moves: [
      [0, 'L'],
      [1, 'R'],
    ] as [number, string][],
  },
  {
    name: 'W PROTECTED',
    short: 'W·P',
    dur: 'left' as const,
    moves: [
      [1, 'L'],
      [1, 'R'],
    ] as [number, string][],
  },
];

const Y_PHASES = [
  {
    name: 'S LEFT · SIDES',
    short: 'S·L',
    dur: 'left' as const,
    moves: [
      [0, 'L'],
      [1, 'R'],
      [2, 'R'],
    ] as [number, string][],
  },
  {
    name: 'NW LEFT · SIDES',
    short: 'NW·L',
    dur: 'left' as const,
    moves: [
      [1, 'L'],
      [2, 'R'],
      [0, 'R'],
    ] as [number, string][],
  },
  {
    name: 'NE LEFT · SIDES',
    short: 'NE·L',
    dur: 'left' as const,
    moves: [
      [2, 'L'],
      [0, 'R'],
      [1, 'R'],
    ] as [number, string][],
  },
];

const PENTA_PHASES = [
  {
    name: 'S · N THROUGH',
    short: 'S·N',
    dur: 'thru' as const,
    moves: [
      [0, 'T'],
      [0, 'R'],
      [3, 'T'],
      [3, 'R'],
    ] as [number, string][],
  },
  {
    name: 'S · N LEFT',
    short: 'S·N·L',
    dur: 'left' as const,
    moves: [
      [0, 'L'],
      [3, 'L'],
    ] as [number, string][],
  },
  {
    name: 'SW · NE',
    short: 'SW·NE',
    dur: 'thru' as const,
    moves: [
      [1, 'T'],
      [1, 'R'],
      [4, 'T'],
      [4, 'R'],
    ] as [number, string][],
  },
  {
    name: 'SW · NE LEFT',
    short: 'SW·NE·L',
    dur: 'left' as const,
    moves: [
      [1, 'L'],
      [4, 'L'],
    ] as [number, string][],
  },
  {
    name: 'NW APPROACH',
    short: 'NW',
    dur: 'left' as const,
    moves: [
      [2, 'L'],
      [2, 'T'],
      [2, 'R'],
    ] as [number, string][],
  },
];

function row(overrides: Partial<DbJunctionDef>): DbJunctionDef {
  return {
    id: 'cross',
    code: 'J07',
    name: 'CENTRAL CROSS',
    shape: 'cross',
    legs: 4,
    leg_angles: [90, 180, 270, 0],
    leg_names: ['S', 'W', 'N', 'E'],
    leg_full: ['SOUTH', 'WEST', 'NORTH', 'EAST'],
    map_pos: { lat: 24.3683, lng: 88.5811 },
    geometry: { hw: 68, rL: 100, rR: 38, boxR: 70, off0: 17, off1: 51, stopD: 96, clearR: 104 },
    phases: CROSS_PHASES as DbJunctionDef['phases'],
    move_w: { L: 0.18, T: 0.6, R: 0.22, '*': 0 },
    created_at: new Date(0),
    ...overrides,
  } as DbJunctionDef;
}

export const DB_ROWS: Record<string, DbJunctionDef> = {
  cross: row({}),
  penta: row({
    id: 'penta',
    code: 'J45',
    name: 'CIVIC PENTA',
    shape: 'penta',
    legs: 5,
    leg_angles: [90, 162, 234, 306, 18],
    leg_names: ['S', 'SW', 'NW', 'N', 'NE'],
    leg_full: ['SOUTH', 'SOUTHWEST', 'NORTHWEST', 'NORTH', 'NORTHEAST'],
    geometry: { hw: 60, rL: 92, rR: 34, boxR: 64, off0: 15, off1: 45, stopD: 92, clearR: 100 },
    phases: PENTA_PHASES as DbJunctionDef['phases'],
    move_w: { L: 0.22, T: 0.5, R: 0.28, '*': 0 },
  }),
  round: row({
    id: 'round',
    code: 'J12',
    name: 'RING PLAZA',
    shape: 'round',
    geometry: {
      R: 88,
      De: 112,
      Dx: 135,
      hw: 40,
      kE: 28,
      kM: 22,
      boxR: 120,
      offA: 20,
      stopD: 150,
      clearR: 150,
      singleLane: true,
    },
    move_w: { L: 0.25, T: 0.45, R: 0.3, '*': 0 },
  }),
  t: row({
    id: 't',
    code: 'J33',
    name: 'HARBOR TEE',
    shape: 't',
    legs: 3,
    leg_angles: [90, 180, 270],
    leg_names: ['S', 'W', 'N'],
    leg_full: ['SOUTH', 'WEST', 'NORTH'],
    phases: T_PHASES as DbJunctionDef['phases'],
    move_w: { L: 0.3, T: 0.55, R: 0.15, '*': 0 },
  }),
  y: row({
    id: 'y',
    code: 'J21',
    name: 'MERIDIAN SPLIT',
    shape: 'y',
    legs: 3,
    leg_angles: [90, 210, 330],
    leg_names: ['S', 'NW', 'NE'],
    leg_full: ['SOUTH', 'NORTHWEST', 'NORTHEAST'],
    geometry: { hw: 60, rL: 96, rR: 36, boxR: 64, off0: 15, off1: 45, stopD: 92, clearR: 100 },
    phases: Y_PHASES as DbJunctionDef['phases'],
    move_w: { L: 0.5, T: 0.5, R: 0, '*': 0 },
  }),
};

export const JUNCTION_IDS = Object.keys(DB_ROWS);

export const JUNCS: Record<string, JunctionDef> = Object.fromEntries(
  Object.entries(DB_ROWS).map(([id, dbRow]) => [id, toSimDef(dbRow)])
);

export const DEFAULT_OPTIONS: SimOptions = {
  thru: 14,
  left: 7,
  yellow: 3,
  allred: 2,
  truck: 12,
  demand: [40, 35, 45, 30],
  seed: 12345,
};

/** Mirrors what the server does when it boots a junction. */
export function makeState(id: string, overrides: Partial<SimOptions> = {}): SimState {
  return createSimState(JUNCS[id], { ...DEFAULT_OPTIONS, ...overrides });
}
