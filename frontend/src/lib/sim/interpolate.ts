/**
 * Snapshot interpolation for the junction desk.
 *
 * The server simulates at 30 Hz but broadcasts a snapshot about ten times a
 * second, so drawing the newest snapshot as-is leaves every vehicle holding for
 * several frames and then jumping. The simulation stays authoritative; this
 * module reconstructs the in-between positions on the client.
 *
 * Pure functions over plain data: no DOM, no clock, no React.
 */

export interface InterpVehicle {
  id: number;
  x: number;
  y: number;
  ang: number;
  v: number;
  len: number;
  w: number;
  type: string;
  color: string;
  brk: number;
  legA: number;
  laneId: number;
  s: number;
}

export interface InterpPed {
  leg: number;
  dir: number;
  t: number;
  off: number;
}

export interface InterpSnapshot {
  /** Junction the snapshot belongs to, so a change can reset the buffer. */
  id: string;
  /** The server's simulation clock, in simulation seconds. */
  simT: number;
  /** Local `performance.now()` when the snapshot arrived, in milliseconds. */
  receivedAt: number;
  vehicles: InterpVehicle[];
  peds: InterpPed[];
  /** Opaque payload the caller wants back on the frame's base snapshot. */
  source?: unknown;
}

export const BUFFER_SIZE = 6;
/** A gap longer than this is a reconnect, a tab switch or a stall. */
export const RESET_GAP_MS = 1000;
/** How far past the newest snapshot a late frame may extrapolate. */
export const MAX_EXTRAPOLATION_S = 0.1;
/** Render this many snapshot intervals behind the newest one. */
const DELAY_INTERVALS = 1.5;
/** Fraction of the drift corrected per frame; small, so the clock never jerks. */
const DRIFT_GAIN = 0.06;

export interface RenderClock {
  simT: number;
  lastNow: number;
  /** True until the first snapshot has been placed. */
  empty: boolean;
}

export function createClock(): RenderClock {
  return { simT: 0, lastNow: 0, empty: true };
}

/** Shortest-arc interpolation, so a heading wrapping past ±π does not spin. */
export function lerpAngle(a: number, b: number, t: number): number {
  let delta = b - a;
  while (delta > Math.PI) delta -= 2 * Math.PI;
  while (delta < -Math.PI) delta += 2 * Math.PI;
  return a + delta * t;
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

const pedKey = (p: InterpPed): string => `${p.leg}:${p.dir}:${p.off}`;

export interface Buffer {
  snapshots: InterpSnapshot[];
  /** Set when the buffer was reset, so the clock snaps instead of sliding. */
  reset: boolean;
}

export function createBuffer(): Buffer {
  return { snapshots: [], reset: false };
}

/**
 * Appends a snapshot. A gap over a second, or a different junction, clears the
 * buffer first so vehicles snap into place instead of sliding across the scene.
 */
export function pushSnapshot(buffer: Buffer, snapshot: InterpSnapshot): void {
  const last = buffer.snapshots[buffer.snapshots.length - 1];
  if (last && (snapshot.id !== last.id || snapshot.receivedAt - last.receivedAt > RESET_GAP_MS)) {
    buffer.snapshots = [];
    buffer.reset = true;
  }
  buffer.snapshots.push(snapshot);
  if (buffer.snapshots.length > BUFFER_SIZE) buffer.snapshots.shift();
}

/** Mean local interval between the buffered snapshots, in milliseconds. */
export function meanIntervalMs(buffer: Buffer): number {
  const s = buffer.snapshots;
  if (s.length < 2) return 100;
  let total = 0;
  for (let i = 1; i < s.length; i++) total += s[i].receivedAt - s[i - 1].receivedAt;
  return total / (s.length - 1);
}

/** Simulation seconds per local second, measured from the buffer. */
export function simRate(buffer: Buffer): number {
  const s = buffer.snapshots;
  if (s.length < 2) return 1;
  const a = s[s.length - 2];
  const b = s[s.length - 1];
  const local = (b.receivedAt - a.receivedAt) / 1000;
  if (local <= 0) return 1;
  return Math.max(0, (b.simT - a.simT) / local);
}

/** Where the render clock should sit: just behind the newest snapshot. */
export function renderTarget(buffer: Buffer): number {
  const s = buffer.snapshots;
  if (s.length === 0) return 0;
  const delay = (DELAY_INTERVALS * meanIntervalMs(buffer)) / 1000;
  return s[s.length - 1].simT - delay * simRate(buffer);
}

/**
 * Advances the render clock. It moves with the local clock at the measured
 * simulation rate, then eases towards the target; it never runs backwards.
 */
export function advanceClock(clock: RenderClock, buffer: Buffer, now: number): number {
  if (buffer.snapshots.length === 0) return clock.simT;
  const latest = buffer.snapshots[buffer.snapshots.length - 1];

  if (clock.empty || buffer.reset) {
    clock.simT = renderTarget(buffer);
    clock.lastNow = now;
    clock.empty = false;
    buffer.reset = false;
    return clock.simT;
  }

  const dt = Math.max(0, (now - clock.lastNow) / 1000);
  clock.lastNow = now;
  const next = clock.simT + dt * simRate(buffer);
  const target = renderTarget(buffer);
  // Ease towards the target, but only ever forwards.
  const eased = next + (target - next) * DRIFT_GAIN;
  clock.simT = Math.max(
    clock.simT,
    Math.min(eased, Math.max(next, latest.simT + MAX_EXTRAPOLATION_S))
  );
  return clock.simT;
}

export interface InterpolatedFrame {
  vehicles: InterpVehicle[];
  peds: InterpPed[];
  /** The snapshot the discrete fields (phase, interval, queues, brake) come from. */
  base: InterpSnapshot;
  simT: number;
}

/**
 * The frame at `renderSimT`: positions, headings and speeds interpolated
 * between the two bracketing snapshots; everything else taken from the nearer
 * one so lamps, stop bars and queues change exactly when the vehicles respond.
 */
export function interpolate(buffer: Buffer, renderSimT: number): InterpolatedFrame | null {
  const s = buffer.snapshots;
  if (s.length === 0) return null;

  const oldest = s[0];
  const newest = s[s.length - 1];

  // Past the newest snapshot: a late packet. Extrapolate a little, then hold.
  if (renderSimT >= newest.simT) {
    const dt = Math.min(renderSimT - newest.simT, MAX_EXTRAPOLATION_S);
    return {
      vehicles: newest.vehicles.map((v) => ({
        ...v,
        x: v.x + Math.cos(v.ang) * v.v * dt,
        y: v.y + Math.sin(v.ang) * v.v * dt,
      })),
      peds: newest.peds,
      base: newest,
      simT: renderSimT,
    };
  }

  if (renderSimT <= oldest.simT) {
    return { vehicles: oldest.vehicles, peds: oldest.peds, base: oldest, simT: renderSimT };
  }

  let lower = oldest;
  let upper = newest;
  for (let i = 1; i < s.length; i++) {
    if (s[i].simT >= renderSimT) {
      lower = s[i - 1];
      upper = s[i];
      break;
    }
  }
  const span = upper.simT - lower.simT;
  const t = span > 0 ? (renderSimT - lower.simT) / span : 0;
  const base = t < 0.5 ? lower : upper;

  const upperById = new Map(upper.vehicles.map((v) => [v.id, v]));
  const vehicles: InterpVehicle[] = [];
  for (const before of lower.vehicles) {
    const after = upperById.get(before.id);
    if (!after) {
      // It left the scene: hold it until the newer snapshot is reached.
      vehicles.push(before);
      continue;
    }
    vehicles.push({
      ...(base.vehicles.find((v) => v.id === before.id) ?? after),
      x: lerp(before.x, after.x, t),
      y: lerp(before.y, after.y, t),
      ang: lerpAngle(before.ang, after.ang, t),
      v: lerp(before.v, after.v, t),
    });
  }
  // A vehicle only in the newer snapshot is not drawn until the clock reaches it.

  const upperPeds = new Map(upper.peds.map((p) => [pedKey(p), p]));
  const peds: InterpPed[] = lower.peds.map((before) => {
    const after = upperPeds.get(pedKey(before));
    return after ? { ...after, t: lerp(before.t, after.t, t) } : before;
  });

  return { vehicles, peds, base, simT: renderSimT };
}
