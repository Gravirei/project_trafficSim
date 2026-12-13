/**
 * GREENWAVE simulation types.
 * Every interface mirrors the runtime shape used in the HTML prototype.
 * Engine functions mutate `SimState` in place (matching the prototype).
 */

export type Leg = number; // 0..n-1, indexes into JunctionDef.legs
export type Move = 'L' | 'T' | 'R' | '*';
export type Interval = 'G' | 'Y' | 'R' | 'WALK';
export type Mode = 'fixed' | 'actuated' | 'manual' | 'ai';
export type JunctionType = 'cross' | 'round' | 'y' | 't' | 'penta';

export interface Phase {
  name: string;
  short: string;
  dur: 'thru' | 'left';
  moves: [Leg, Move][];
}

export interface JunctionDef {
  id: string;
  code: string;
  name: string;
  shape: string;
  type?: JunctionType;
  legs: number[]; // compass angles
  legNames: string[];
  legFull: string[];
  legLabel: string[];
  // cross / y / t
  hw?: number;
  // round-only
  R?: number;
  offA?: number;
  De?: number;
  Dx?: number;
  kM?: number;
  kE?: number;
  moveW: Record<Move, number>;
  phases: Phase[];
  mapPos: { lat: number; lng: number };
}

export interface PathPoint {
  pts: [number, number][];
  cum: number[];
  total: number;
  cs: number;
  ce: number;
  // round-only extras
  mergeS?: number;
  arcS?: number;
  arcE?: number;
  exitE?: number;
  bmA?: number;
  bxA?: number;
  yieldS?: number;
  slowS: number;
  slowE: number;
  slowV: number;
  mv: Move;
  legA: number;
  legB: number;
  lane: number;
  laneId: number;
  stopS: number;
  clearS: number;
}

export type VehicleType = 'car' | 'cng' | 'bus' | 'truck' | 'bike' | 'EV';

export interface Vehicle {
  id: number;
  path: PathPoint;
  mv: Move;
  type: VehicleType;
  color: string;
  len: number;
  w: number;
  desired: number;
  v: number;
  s: number;
  wait: number;
  /** Seconds spent stationary. Drives the deadlock breaker. */
  stall: number;
  brk: boolean;
  target: number;
  circAng: number | null;
  laneId: number;
  x: number;
  y: number;
  ang: number;
}

export interface Ped {
  leg: number;
  dir: 1 | -1;
  t: number;
  off: number;
  sp: number;
}

export type LogTag = 'phase' | 'ev' | 'ped' | 'mode' | 'sys';

export interface LogEntry {
  t: string;
  tag: LogTag;
  msg: string;
  /** What `msg` says, as a key and its parts, for the console to render. */
  i18n?: { key: string; params?: Record<string, string | number>; text?: string };
}

export interface PreemptState {
  k: number;
  evId: number;
}

export interface ControllerState {
  mode: Mode;
  phase: number;
  interval: Interval;
  t: number;
  resting: boolean;
  pedPending: boolean;
  pedActive: boolean;
  pedSide: number;
  pedDur: number;
  preempt: PreemptState | null;
  /** Green planned for the active phase when it started (adaptive modes). */
  plan: number;
  /** Seconds since the active phase last had a vehicle in its detection zone. */
  gap: number;
  /** Phase an operator asked for; served after the normal yellow and all-red. */
  request: number | null;
  /** Sim time since which each phase has had an unserved call, or null. */
  callSince: (number | null)[];
  /** Cycle length the adaptive planner is currently working to, in seconds. */
  cycleLength: number;
  /** Times the starvation watchdog had to force a phase. Should stay zero. */
  watchdogTrips: number;
  /** Greens served since the junction started. */
  cycles: number;
  /** Greens that ended because they reached the planned maximum. */
  maxOuts: number;
  /** Per phase, over the current window: greens served and greens that maxed out. */
  greensByPhase: number[];
  maxOutsByPhase: number[];
  /** Simulated time the current window started at. */
  windowStart: number;
}

export interface SimStats {
  served: number;
  waitSum: number;
  waitMax: number;
}

/** A timing plan: what every phase gets, and the clearance between them. */
export interface TimingPlan {
  yellow: number;
  allred: number;
  /** Fixed-mode green per phase, in phase order. */
  greens: number[];
  /** Shortest and longest green adaptive control may give each phase. */
  minGreens: number[];
  maxGreens: number[];
  /** The range the AI tunes inside, per phase; null where it has none. */
  aiMin: (number | null)[];
  aiMax: (number | null)[];
}

export interface SimGlobals extends TimingPlan {
  truck: number;
  speed: number;
  demand: number[];
  /** Phase the AI layer asked to favour; weights its green, never reorders. */
  preferredPhase: number | null;
  /** A plan saved since the last cycle, which takes effect at the next one. */
  pending: TimingPlan | null;
}

/** Seeded random source. Injected so a run can be replayed exactly. */
export type Rng = () => number;

export interface SimState {
  rng: Rng;
  /** Approaches whose detector has failed; the controller cannot see them. */
  blindLegs: Set<number>;
  J: JunctionDef;
  booted: boolean;
  night: boolean;
  paused: boolean;
  inited: boolean;
  G: SimGlobals;
  ctl: ControllerState;
  vehs: Vehicle[];
  peds: Ped[];
  exits: number[];
  vid: number;
  simT: number;
  sel: Vehicle | null;
  lastHud: number;
  stats: SimStats;
  logs: LogEntry[];
  paths: Record<number, Record<number, PathPoint>>;
  mvMap: Record<number, Record<string, PathPoint>>;
  /** Smoothed arrival rate per approach, vehicles per second, as a detector counts it. */
  arrRate: number[];
  /** Vehicles that arrived while the approach entry was blocked; they enter as space frees. */
  pending: number[];
  // UI hooks (set by useDeskController)
  onToast?: (msg: string) => void;
  /** Called for every controller log entry as it is produced, so the server
   *  can persist the ones worth keeping without polling `logs`. */
  onLog?: (entry: { simT: number; tag: LogTag; msg: string }) => void;
}
