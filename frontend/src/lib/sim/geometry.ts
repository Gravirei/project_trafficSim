/**
 * Path building for the simulator.
 *
 * The road geometry itself lives in `junctionGeometry.ts`, which is the single
 * source of truth for lanes, the junction box and the stop lines. This file
 * turns that geometry into the `PathPoint` records the simulator and the
 * renderer consume, and keeps the small helpers they share.
 *
 * Pure functions; no DOM mutation.
 */

import { clamp } from './helpers';
import { buildJunctionGeometry, type TurnKind } from './junctionGeometry';
import type { JunctionDef, Move, PathPoint } from './types';

const RAD = Math.PI / 180;

/** Build every leg→leg path for a junction. */
export function buildPaths(J: JunctionDef): {
  paths: Record<number, Record<number, PathPoint>>;
  mvMap: Record<number, Record<string, PathPoint>>;
} {
  const geometry = buildJunctionGeometry(J.legs, (J.hw as number) ?? 34);
  const n = geometry.legs.length;
  const paths: Record<number, Record<number, PathPoint>> = Array.from(
    { length: n },
    () => ({}) as Record<number, PathPoint>
  );
  const mvMap: Record<number, Record<string, PathPoint>> = Array.from(
    { length: n },
    () => ({}) as Record<string, PathPoint>
  );

  for (const move of geometry.moves) {
    const p: PathPoint = {
      pts: move.pts,
      cum: move.cum,
      total: move.total,
      cs: move.cs,
      ce: move.ce,
      slowS: Infinity,
      slowE: Infinity,
      slowV: 99,
      mv: move.mv as Move,
      legA: move.a,
      legB: move.b,
      lane: move.k,
      laneId: geometry.lanes === 1 ? move.a : move.a * 2 + move.k,
      stopS: move.stopS,
      clearS: move.clearS,
    };
    // Turning movements slow through the bend; a through movement does not.
    if (move.mv !== 'T') {
      p.slowS = move.cs - 40;
      p.slowE = move.ce + 8;
      p.slowV = move.mv === 'L' ? 34 : 30;
    }
    paths[move.a][move.b] = p;
    mvMap[move.a][move.mv] = p;
  }

  return { paths, mvMap };
}

/** Resolve a phase move to a path, tolerating missing L/T/R slots. */
export function resolveMovePath(
  mvMap: Record<number, Record<string, PathPoint>>,
  paths: Record<number, Record<number, PathPoint>> | undefined,
  leg: number,
  mv: Move
): PathPoint | null {
  const fromLeg = mvMap?.[leg];
  if (fromLeg && fromLeg[mv]) return fromLeg[mv];
  if (paths && paths[leg]) {
    for (const p of Object.values(paths[leg])) {
      if (p.mv === mv) return p;
    }
  }
  return null;
}

/** Human-readable "S▸N  W▸E" labels for the current phase. Never throws. */
export function formatPhaseServing(
  J: JunctionDef,
  moves: readonly (readonly [number, Move | '*'])[],
  mvMap: Record<number, Record<string, PathPoint>>,
  paths?: Record<number, Record<number, PathPoint>>
): string {
  return moves
    .map((m) => {
      const legName = J.legNames[m[0]] ?? `L${m[0]}`;
      if (m[1] === '*') return `${legName}▸ALL`;
      const p = resolveMovePath(mvMap, paths, m[0], m[1]);
      if (!p) return `${legName}▸${m[1]}`;
      return `${legName}▸${J.legNames[p.legB] ?? p.legB}`;
    })
    .join('  ');
}

/** Binary-search sample a position + heading along a path. */
export function posAt(path: PathPoint, s: number): { x: number; y: number; ang: number } {
  s = clamp(s, 0, path.total - 0.001);
  let lo = 0;
  let hi = path.cum.length - 1;
  while (lo < hi) {
    const md = (lo + hi) >> 1;
    if (path.cum[md] < s) lo = md + 1;
    else hi = md;
  }
  const i = Math.max(1, lo);
  const t = (s - path.cum[i - 1]) / (path.cum[i] - path.cum[i - 1] || 1);
  const a = path.pts[i - 1];
  const b = path.pts[i];
  return {
    x: a[0] + (b[0] - a[0]) * t,
    y: a[1] + (b[1] - a[1]) * t,
    ang: Math.atan2(b[1] - a[1], b[0] - a[0]),
  };
}

/** Project a world (x,y) onto a path; returns null if too far. */
export function project(path: PathPoint, x: number, y: number): { s: number; lat: number } | null {
  let bi = -1;
  let bd = 1e9;
  for (let i = 0; i < path.pts.length; i++) {
    const dx = path.pts[i][0] - x;
    const dy = path.pts[i][1] - y;
    const d = dx * dx + dy * dy;
    if (d < bd) {
      bd = d;
      bi = i;
    }
  }
  if (bd > 400) return null;
  return { s: path.cum[bi], lat: Math.sqrt(bd) };
}

/** The turn kind the geometry assigned to a leg pair, for phase tables. */
export function turnKindFor(J: JunctionDef, a: number, b: number): TurnKind | null {
  const geometry = buildJunctionGeometry(J.legs, (J.hw as number) ?? 34);
  const move = geometry.moves.find((m) => m.a === a && m.b === b);
  return move ? move.mv : null;
}

export { RAD };
