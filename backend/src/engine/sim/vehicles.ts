/**
 * Vehicle spawning, kinematics, and pedestrian updates.
 * Verbatim port of traffic.html lines 959-1142.
 * Pure functions over SimState — no React, no DOM.
 */

import { clamp } from './helpers';
import { FOLLOW_GAP, SPAWN_ORDER, SPAWN_SPACING, VEHICLE_SPECS } from './constants';
import { posAt, project } from './geometry';
import type { Move, SimState, Vehicle, VehicleType } from './types';

export function makeVeh(S: SimState, a: number, b: number, mv: Move, type: VehicleType): Vehicle {
  const path = S.paths[a][b];
  const spec = VEHICLE_SPECS[type];
  const color = spec.colors[(S.rng() * spec.colors.length) | 0];
  return {
    id: S.vid++,
    path,
    mv,
    type,
    color,
    len: spec.len,
    w: spec.w,
    desired: spec.des,
    v: Math.min(spec.des * 0.7, 32),
    s: 0,
    wait: 0,
    stall: 0,
    brk: false,
    target: 0,
    circAng: null,
    laneId: path.laneId,
    x: path.pts[0][0],
    y: path.pts[0][1],
    ang: 0,
  };
}

/** Pick a movement (L/T/R) for leg `a` weighted by J.moveW. */
export function pickMove(S: SimState, a: number): Move {
  const avail = Object.keys(S.mvMap[a]) as Move[];
  let sum = 0;
  const ws = avail.map((m) => {
    const w = S.J.moveW[m] ?? 0.25;
    sum += w;
    return w;
  });
  let r = S.rng() * sum;
  for (let i = 0; i < avail.length; i++) {
    r -= ws[i];
    if (r <= 0) return avail[i];
  }
  return avail[avail.length - 1];
}

/** Draw a vehicle type from the spawn shares. */
function pickType(S: SimState): VehicleType {
  let r = S.rng();
  for (const type of SPAWN_ORDER) {
    r -= VEHICLE_SPECS[type].share;
    if (r <= 0) return type;
  }
  return 'car';
}

/** Puts one vehicle on approach `a` if its entry has room; returns whether it did. */
export function trySpawn(S: SimState, a: number): boolean {
  const mv = pickMove(S, a);
  const p = S.mvMap[a][mv];
  for (const u of S.vehs) {
    if (u.laneId === p.laneId && u.s < u.len + SPAWN_SPACING) return false;
  }
  S.vehs.push(makeVeh(S, a, p.legB, mv, pickType(S)));
  return true;
}

/**
 * Keep the box clear: a vehicle does not enter on green if the vehicle ahead
 * on its path is standing still inside the box, because it would be stranded
 * there when the signal changes and block the crossing traffic.
 */
function boxBlocked(S: SimState, v: Vehicle): boolean {
  for (const u of S.vehs) {
    if (u === v || u.path !== v.path) continue;
    if (u.s > v.path.stopS && u.s < v.path.clearS + v.len && u.stall > 1) return true;
  }
  return false;
}

export function greenFor(S: SimState, leg: number, mv: Move): boolean {
  if (S.ctl.interval !== 'G') return false;
  return S.J.phases[S.ctl.phase].moves.some((m) => m[0] === leg && (m[1] === '*' || m[1] === mv));
}

export function circBlocked(S: SimState, v: Vehicle): boolean {
  const beta = (v.path.bmA as number) ?? 0;
  for (const u of S.vehs) {
    if (u === v || u.circAng == null) continue;
    const up = (((u.circAng - beta) % 360) + 360) % 360;
    if (up > 0 && up < 85) return true;
  }
  return false;
}

/**
 * How long a vehicle must sit stationary before it is allowed to ignore
 * vehicles on other paths. Long enough that normal queueing and red lights are
 * untouched, short enough that a mutual block clears.
 */
const GRIDLOCK_SECONDS = 12;

/**
 * A vehicle that has been stationary for a long time while free to move is
 * gridlocked: two vehicles on converging paths each see the other as an
 * obstacle and both stop forever. Letting the stalled vehicle ignore
 * cross-path traffic breaks the cycle; it still respects the vehicle ahead of
 * it on its own path, so a queue never drives through itself.
 */
function isGridlocked(S: SimState, v: Vehicle): boolean {
  if (v.stall < GRIDLOCK_SECONDS) return false;
  return greenFor(S, v.path.legA, v.path.mv) || v.s >= v.path.stopS;
}

export function obstacleDist(S: SimState, v: Vehicle): number {
  let best = Infinity;
  const gridlocked = isGridlocked(S, v);
  for (const u of S.vehs) {
    if (u === v) continue;
    if (u.path === v.path) {
      if (u.s > v.s) {
        const g = u.s - v.s - (u.len + v.len) / 2 - FOLLOW_GAP;
        if (g < best) best = g;
      }
      continue;
    }
    if (gridlocked) continue;
    const dx = u.x - v.x;
    const dy = u.y - v.y;
    if (dx * dx + dy * dy > 16900) continue;
    const pr = project(v.path, u.x, u.y);
    if (!pr || pr.s <= v.s + 1 || pr.lat >= 15) continue;
    if (v.id < u.id) {
      const mp = project(u.path, v.x, v.y);
      if (mp && mp.s > u.s + 1 && mp.lat < 15) continue;
    }
    const g = pr.s - v.s - (u.len + v.len) / 2 - FOLLOW_GAP;
    if (g < best) best = g;
  }
  return best;
}

export function updateVehicles(S: SimState, dt: number): void {
  // First pass: compute target speeds
  for (const v of S.vehs) {
    let stopD = Infinity;
    const g = greenFor(S, v.path.legA, v.path.mv);
    if (v.s < v.path.stopS - 2 && (!g || boxBlocked(S, v))) stopD = v.path.stopS - 4 - v.s;
    else if (v.path.yieldS != null && g && v.s < v.path.yieldS - 2 && circBlocked(S, v)) {
      stopD = v.path.yieldS - 4 - v.s;
    }
    const d = Math.min(stopD, obstacleDist(S, v));
    let target = v.desired;
    if (v.s > v.path.slowS && v.s < v.path.slowE) target = Math.min(target, v.path.slowV);
    if (d < 1e4)
      target = d <= 0.6 ? 0 : Math.min(target, Math.sqrt(2 * 130 * Math.max(0, d - 1)) * 0.95);
    v.target = target;
  }
  // Second pass: integrate
  for (const v of S.vehs) {
    const a = VEHICLE_SPECS[v.type].accel;
    const dv = v.target - v.v;
    v.brk = dv < -6;
    v.v += clamp(dv, -230 * dt, a * dt);
    if (v.v < 0.4 && v.target < 0.5) v.v = 0;
    v.s += v.v * dt;
    if (v.v < 3 && v.s < v.path.stopS) v.wait += dt;
    // Only genuine movement clears the counter. A vehicle creeping at a
    // crawl inside a jam is still stuck, so a low threshold would keep
    // resetting the breaker and let the gridlock persist.
    v.stall = v.v > 2 ? 0 : v.stall + dt;
    const p = posAt(v.path, v.s);
    v.x = p.x;
    v.y = p.y;
    v.ang = p.ang;
    if (S.J.type === 'round') {
      const q = v.path;
      if (v.s >= (q.mergeS as number) && v.s < (q.arcS as number)) v.circAng = q.bmA as number;
      else if (v.s >= (q.arcS as number) && v.s <= (q.arcE as number)) {
        v.circAng =
          (q.bmA as number) - (v.s - (q.arcS as number)) / (S.J.R as number) / (Math.PI / 180);
      } else if (v.s > (q.arcE as number) && v.s <= (q.exitE as number) + 6) {
        v.circAng = q.bxA as number;
      } else v.circAng = null;
    }
  }
  // Third pass: remove exited vehicles
  for (let i = S.vehs.length - 1; i >= 0; i--) {
    const v = S.vehs[i];
    if (v.s >= v.path.total - 4) {
      S.vehs.splice(i, 1);
      S.stats.served++;
      S.stats.waitSum += v.wait;
      S.stats.waitMax = Math.max(S.stats.waitMax, v.wait);
      S.exits.push(S.simT);
      if (S.sel === v) S.sel = null;
    }
  }
}

export function updatePeds(S: SimState, dt: number): void {
  for (let i = S.peds.length - 1; i >= 0; i--) {
    const p = S.peds[i];
    p.t += (dt * p.sp) / S.ctl.pedDur;
    if (p.t > 1.06) S.peds.splice(i, 1);
  }
}
