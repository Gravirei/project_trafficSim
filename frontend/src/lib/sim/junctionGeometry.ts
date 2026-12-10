/**
 * Junction geometry — one source of truth for where the roads are and how a
 * vehicle drives through them.
 *
 * Ported from prototypes/console/junction.js (`JX.build`, `JX.posAt`). The
 * demo draws a 480-unit scene centred at 240; the app simulates a 900-unit
 * world centred at 450, so every demo length is multiplied by 900 / 480.
 *
 * Three properties this file exists to guarantee:
 * 1. Lanes are always inside the road: half-width = lanesPerDir × laneWidth
 *    + gutter, lane centres at (k + 0.5) × laneWidth from the centre line.
 * 2. `leg_angles` in the database are COMPASS bearings (0 = north, clockwise),
 *    so the screen angle is bearing − 90° and the view is north-up like the map.
 * 3. Traffic keeps LEFT (Bangladesh): inbound lanes sit on the clockwise normal
 *    of the leg's outward unit vector, outbound on the anticlockwise normal.
 *
 * This file is duplicated verbatim in frontend/src/lib/sim/junctionGeometry.ts
 * because the backend is CommonJS with `rootDir: ./src` and the frontend
 * resolves through a bundler; tests/osm/geometryParity.test.ts asserts the two
 * produce identical paths.
 */

const K = 900 / 480;

/** World size and centre. */
export const SZ = 900;
export const C = 450;
/** Distance from the centre at which a path starts, so vehicles enter from off-screen. */
export const EDGE = 262 * K;
/** Lane width, sidewalk width and kerb gutter, in world units. */
export const LW = 14 * K;
export const SW = 11 * K;
export const GUT = 2 * K;

const RAD = Math.PI / 180;
const STEP = 12 * K;
const CROSSING_GAP = 3 * K;
const CROSSING_LEN = 9 * K;
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

export type Vec = [number, number];
export type TurnKind = 'L' | 'T' | 'R';

const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1]];
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1]];
const mul = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1];
const cross = (a: Vec, b: Vec): number => a[0] * b[1] - a[1] * b[0];
/** Screen coordinates (y down): the clockwise normal of u. */
const cw = (u: Vec): Vec => [-u[1], u[0]];
const ccw = (u: Vec): Vec => [u[1], -u[0]];

export interface GeometryLeg {
  i: number;
  /** Compass bearing in degrees, 0 = north, clockwise. */
  bearing: number;
  /** Compass octant name, suffixed when two legs share an octant. */
  name: string;
  /** Outward unit vector in screen space. */
  u: Vec;
  /** Screen angle in radians. */
  th: number;
  /** Distance from the centre to the start and end of the zebra crossing. */
  cwS: number;
  cwE: number;
  /** Distance from the centre to the stop line. */
  stop: number;
}

export interface GeometryMove {
  a: number;
  b: number;
  mv: TurnKind;
  /** Inbound lane index, 0 = nearest the centre line. */
  k: number;
  pts: Vec[];
  cum: number[];
  total: number;
  /** Path length from the start to the stop line. */
  stopS: number;
  /** Path length at the start of the turn and at its end. */
  cs: number;
  ce: number;
  /** Path length at which the vehicle has left the junction box. */
  clearS: number;
}

export interface GeometryCorner {
  p: Vec;
  legs: number[];
}

export interface JunctionGeometry {
  /** Lanes per direction, derived from the seed's road half-width. */
  lanes: number;
  /** Road half-width, derived so every lane centre is inside it. */
  w: number;
  legs: GeometryLeg[];
  /** Junction box, from road-edge intersections. */
  box: GeometryCorner[];
  /** The same polygon one sidewalk width further out. */
  walk: GeometryCorner[];
  moves: GeometryMove[];
  cen: Vec;
}

/** Distance of each lane centre from the road's centre line, inner lane first. */
export function laneCentres(hw: number): number[] {
  const lanes = hw >= 68 ? 2 : 1;
  return Array.from({ length: lanes }, (_, k) => (k + 0.5) * LW);
}

/** Compass octant name for a bearing, matching the seed's naming. */
export function compassName(bearing: number): string {
  return COMPASS[Math.round(bearing / 45) % 8];
}

function corners(legs: GeometryLeg[], hw: number, cen: Vec): GeometryCorner[] {
  const order = [...legs].sort((a, b) => a.bearing - b.bearing);
  const pts: GeometryCorner[] = [];

  order.forEach((A, k) => {
    const B = order[(k + 1) % order.length];
    let gap = (B.bearing - A.bearing + 360) % 360;
    if (order.length === 1) gap = 360;
    const pA = add(cen, mul(cw(A.u), hw));
    const pB = add(cen, mul(ccw(B.u), hw));

    if (gap > 150) {
      // Wide gap, the open side of a T: a straight edge, plus the far side of
      // the box when the gap is very wide.
      pts.push({ p: pA, legs: [A.i] });
      if (gap > 210) pts.push({ p: add(cen, mul(add(A.u, B.u), -hw * 0.6)), legs: [] });
      pts.push({ p: pB, legs: [B.i] });
      return;
    }

    // Solve pA + t·uA = pB + s·uB for the intersection of the two road edges.
    const den = cross(A.u, B.u);
    const delta = sub(pB, pA);
    const lim = hw * 5;
    const t = Math.max(-hw, Math.min(lim, cross(delta, B.u) / den));
    pts.push({ p: add(pA, mul(A.u, t)), legs: [A.i, B.i] });
  });

  return pts;
}

/**
 * Builds the geometry for a junction from its compass bearings and the seed's
 * road half-width. Nothing here reads the database or the DOM.
 */
export function buildJunctionGeometry(bearings: number[], hw: number): JunctionGeometry {
  const lanes = hw >= 68 ? 2 : 1;
  const w = lanes * LW + GUT;
  const cen: Vec = [C, C];

  const legs: GeometryLeg[] = bearings.map((bearing, i) => {
    const th = (bearing - 90) * RAD;
    return {
      i,
      bearing,
      name: compassName(bearing),
      u: [Math.cos(th), Math.sin(th)],
      th,
      cwS: 0,
      cwE: 0,
      stop: 0,
    };
  });

  // Two legs can round to the same octant on an irregular junction.
  const seen = new Map<string, number>();
  for (const leg of legs) {
    const count = (seen.get(leg.name) ?? 0) + 1;
    seen.set(leg.name, count);
    if (count > 1) leg.name += String(count);
  }

  const box = corners(legs, w, cen);
  const walk = corners(legs, w + SW, cen);

  // The stop line sits beyond the furthest box corner on that leg, then the
  // zebra crossing, then a gap.
  for (const leg of legs) {
    let furthest = w * 0.5;
    for (const corner of box) {
      if (corner.legs.includes(leg.i)) {
        furthest = Math.max(furthest, dot(sub(corner.p, cen), leg.u));
      }
    }
    leg.cwS = furthest + CROSSING_GAP;
    leg.cwE = leg.cwS + CROSSING_LEN;
    leg.stop = leg.cwE + CROSSING_GAP;
  }

  // Inbound lanes sit on the clockwise side of the leg (left-hand traffic).
  const inPt = (leg: GeometryLeg, s: number, k: number): Vec =>
    add(add(cen, mul(leg.u, s)), mul(cw(leg.u), (k + 0.5) * LW));
  const outPt = (leg: GeometryLeg, s: number, k: number): Vec =>
    add(add(cen, mul(leg.u, s)), mul(ccw(leg.u), (k + 0.5) * LW));

  // Left-hand traffic: the kerb-side turn and the through movement share the
  // kerb lane, the right turn crosses oncoming traffic from the inner lane.
  const laneFor = (mv: TurnKind): number => (lanes === 1 ? 0 : mv === 'R' ? 0 : 1);

  const moves: GeometryMove[] = [];
  for (const A of legs) {
    for (const B of legs) {
      if (A === B) continue;
      const f = mul(A.u, -1);
      const g = B.u;
      const delta = Math.atan2(cross(f, g), dot(f, g)) / RAD;
      // A U-turn is not a movement this junction serves.
      if (Math.abs(delta) > 160) continue;
      const mv: TurnKind = Math.abs(delta) <= 40 ? 'T' : delta > 0 ? 'R' : 'L';
      const k = laneFor(mv);

      const pts: Vec[] = [];
      for (let s = EDGE; s > A.stop; s -= STEP) pts.push(inPt(A, s, k));

      const P0 = inPt(A, A.stop, k);
      const P3 = outPt(B, B.cwE + CROSSING_GAP, k);
      const turnStart = pts.length;
      // Where the inbound and outbound lane centre-lines cross. Both lines lie
      // inside the carriageway, so a curve that rounds this corner stays on the
      // road even when two legs meet at a sharp angle; a free Bezier between the
      // stop lines cuts across the wedge of ground between them.
      const inDir = mul(A.u, -1);
      const den = cross(inDir, B.u);
      const tIn = Math.abs(den) > 1e-6 ? cross(sub(P3, P0), B.u) / den : -1;
      const tOut = Math.abs(den) > 1e-6 ? cross(sub(P3, P0), inDir) / den : -1;
      if (mv !== 'T' && tIn > 0 && tOut < 0) {
        const X = add(P0, mul(inDir, tIn));
        // Keep the corner cut inside the margin between the lane centre and the
        // kerb: a quadratic with arms r cuts r/2·cos(φ/2) towards the corner,
        // and the kerb corner is margin/sin(φ/2) away, so r < 4·margin/sin φ.
        const margin = w - (k + 0.5) * LW;
        const sinPhi = Math.abs(cross(A.u, B.u));
        const r = Math.min(tIn, -tOut, 40 * K, (3 * margin) / Math.max(sinPhi, 0.05));
        const Pa = add(X, mul(inDir, -r));
        const Pb = add(X, mul(B.u, r));
        if (tIn - r > 1) pts.push(P0);
        for (let i = 0; i <= 16; i++) {
          const t = i / 16;
          const q = 1 - t;
          pts.push([
            q * q * Pa[0] + 2 * q * t * X[0] + t * t * Pb[0],
            q * q * Pa[1] + 2 * q * t * X[1] + t * t * Pb[1],
          ]);
        }
        if (-tOut - r > 1) pts.push(P3);
      } else {
        const h = Math.hypot(...sub(P3, P0)) * 0.45;
        const P1 = add(P0, mul(A.u, -h));
        const P2 = add(P3, mul(B.u, -h));
        for (let i = 0; i <= 16; i++) {
          const t = i / 16;
          const q = 1 - t;
          pts.push([
            q * q * q * P0[0] + 3 * q * q * t * P1[0] + 3 * q * t * t * P2[0] + t * t * t * P3[0],
            q * q * q * P0[1] + 3 * q * q * t * P1[1] + 3 * q * t * t * P2[1] + t * t * t * P3[1],
          ]);
        }
      }
      const turnEnd = pts.length - 1;
      for (let s = B.cwE + CROSSING_LEN + CROSSING_GAP; s < EDGE + 30 * K; s += STEP) {
        pts.push(outPt(B, s, k));
      }

      const cum = [0];
      for (let i = 1; i < pts.length; i++) {
        cum.push(cum[i - 1] + Math.hypot(...sub(pts[i], pts[i - 1])));
      }

      moves.push({
        a: A.i,
        b: B.i,
        mv,
        k,
        pts,
        cum,
        total: cum[cum.length - 1],
        stopS: EDGE - A.stop,
        cs: cum[turnStart],
        ce: cum[turnEnd],
        clearS: cum[turnEnd],
      });
    }
  }

  return { lanes, w, legs, box, walk, moves, cen };
}

/** Binary-search a position and heading along a move. */
export function posAt(move: GeometryMove, s: number): { x: number; y: number; ang: number } {
  const clamped = Math.max(0, Math.min(move.total - 0.01, s));
  let lo = 0;
  let hi = move.cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (move.cum[mid] < clamped) lo = mid + 1;
    else hi = mid;
  }
  const i = Math.max(1, lo);
  const a = move.pts[i - 1];
  const b = move.pts[i];
  const t = (clamped - move.cum[i - 1]) / (move.cum[i] - move.cum[i - 1] || 1);
  return {
    x: a[0] + (b[0] - a[0]) * t,
    y: a[1] + (b[1] - a[1]) * t,
    ang: Math.atan2(b[1] - a[1], b[0] - a[0]),
  };
}

function insidePolygon(p: Vec, polygon: GeometryCorner[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i].p;
    const b = polygon[j].p;
    if (
      a[1] > p[1] !== b[1] > p[1] &&
      p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]
    ) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * True when a world point is on the carriageway: either on one of the leg
 * strips or inside the junction box. The regression test for the reported bug
 * samples every movement path and asserts this holds everywhere.
 */
export function isOnRoad(geometry: JunctionGeometry, x: number, y: number): boolean {
  const p: Vec = [x, y];
  if (insidePolygon(p, geometry.box)) return true;
  const d = sub(p, geometry.cen);
  return geometry.legs.some((leg) => {
    const along = dot(d, leg.u);
    if (along < -2) return false;
    return Math.abs(cross(leg.u, d)) <= geometry.w;
  });
}
