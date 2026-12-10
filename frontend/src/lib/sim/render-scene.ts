/**
 * Junction scene renderer.
 *
 * Ported from prototypes/console/junction.js (`JX.drawStatic`, `drawVehicle`,
 * `JX.draw`). The demo draws a 480-unit scene; this draws the 900-unit world
 * the server simulates, so every demo length is multiplied by 900 / 480.
 *
 * Everything is drawn as vectors through the caller's zoom/pan transform, so
 * the scene stays sharp at any zoom. Nothing is upscaled from a bitmap.
 */

import { C, EDGE, SW, LW, SZ, type JunctionGeometry, type Vec } from './junctionGeometry';
import type { JunctionDef, VehicleType } from './types';

/** Demo scene unit -> world unit. */
const K = SZ / 480;

export type SceneTheme = 'dark' | 'light';

export const PAL: Record<SceneTheme, Record<string, string | string[]>> = {
  dark: {
    ground: '#141b4c',
    park: '#16284f',
    bld: ['#1f2966', '#222d6e', '#1c2560'],
    roofEdge: 'rgba(143,160,230,.18)',
    tree: '#1f6f66',
    treeHi: '#2a8a7d',
    walk: '#2a3786',
    kerb: '#4a5bc0',
    road: '#0a0e2c',
    lane: 'rgba(200,208,245,.55)',
    center: '#e8c45a',
    cross: 'rgba(225,230,255,.85)',
    label: '#e7eaff',
    tag: '#0d1338',
    shadow: 'rgba(0,0,0,.35)',
  },
  light: {
    ground: '#e3e7f7',
    park: '#d5eee6',
    bld: ['#cdd3ee', '#c6cdeb', '#d3d8f0'],
    roofEdge: 'rgba(60,80,182,.18)',
    tree: '#8fd9c6',
    treeHi: '#b2e8da',
    walk: '#f6f7fe',
    kerb: '#aeb7e6',
    road: '#3b4270',
    lane: 'rgba(255,255,255,.75)',
    center: '#f2c94c',
    cross: 'rgba(255,255,255,.9)',
    label: '#1c2462',
    tag: '#ffffff',
    shadow: 'rgba(28,36,98,.18)',
  },
};

export const SIGC = { G: '#3fcfb6', Y: '#f2c14b', R: '#e2588f' } as const;

export interface SceneVehicle {
  x: number;
  y: number;
  ang: number;
  /** Speed in world units per second, as broadcast by the server. */
  v: number;
  len: number;
  w: number;
  type: VehicleType;
  color: string;
  brk: boolean;
  legA: number;
  laneId: number;
  s: number;
}

export interface ScenePed {
  leg: number;
  dir: 1 | -1;
  t: number;
  off: number;
}

export interface SceneState {
  vehicles: SceneVehicle[];
  peds: ScenePed[];
  phase: number;
  interval: string;
  simT: number;
  queues: number[];
  pedActive: boolean;
  pedSide: number;
  pedPending: boolean;
}

export interface SceneView {
  z: number;
  cx: number;
  cy: number;
}

export interface SceneOptions {
  theme: SceneTheme;
  view: SceneView;
  labels: boolean;
  detectors: boolean;
  paths: boolean;
}

const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1]];
const mul = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k];
const cw = (u: Vec): Vec => [-u[1], u[0]];
const ccw = (u: Vec): Vec => [u[1], -u[0]];

function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function poly(g: CanvasRenderingContext2D, pts: Vec[]): void {
  g.beginPath();
  pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
  g.closePath();
  g.fill();
}

function rrect(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}

function legRect(
  G: JunctionGeometry,
  L: JunctionGeometry['legs'][number],
  hw: number,
  from = 0
): Vec[] {
  const n = cw(L.u);
  const a = add(G.cen, mul(L.u, from));
  const b = add(G.cen, mul(L.u, EDGE + 40 * K));
  return [add(a, mul(n, hw)), add(b, mul(n, hw)), add(b, mul(n, -hw)), add(a, mul(n, -hw))];
}

function tree(
  g: CanvasRenderingContext2D,
  P: Record<string, string | string[]>,
  x: number,
  y: number,
  rad: number
): void {
  g.fillStyle = P.shadow as string;
  g.beginPath();
  g.arc(x + 1.2 * K, y + 1.5 * K, rad, 0, 7);
  g.fill();
  g.fillStyle = P.tree as string;
  g.beginPath();
  g.arc(x, y, rad, 0, 7);
  g.fill();
  g.fillStyle = P.treeHi as string;
  g.beginPath();
  g.arc(x - rad * 0.3, y - rad * 0.3, rad * 0.45, 0, 7);
  g.fill();
}

/** Road arrows in the local frame: +x is the direction of travel. */
function arrows(g: CanvasRenderingContext2D, kinds: string[], color: string): void {
  g.strokeStyle = color;
  g.fillStyle = color;
  g.lineWidth = 1.1 * K;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  const head = (x: number, y: number, ang: number) => {
    g.save();
    g.translate(x, y);
    g.rotate(ang);
    g.beginPath();
    g.moveTo(1.6 * K, 0);
    g.lineTo(-1.4 * K, -1.6 * K);
    g.lineTo(-1.4 * K, 1.6 * K);
    g.closePath();
    g.fill();
    g.restore();
  };
  g.beginPath();
  g.moveTo(-6 * K, 0);
  g.lineTo(0, 0);
  g.stroke();
  if (kinds.includes('T')) {
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(5 * K, 0);
    g.stroke();
    head(5.5 * K, 0, 0);
  }
  if (kinds.includes('L')) {
    g.beginPath();
    g.moveTo(0, 0);
    g.quadraticCurveTo(3 * K, 0, 3 * K, -3.5 * K);
    g.stroke();
    head(3 * K, -4 * K, -Math.PI / 2);
  }
  if (kinds.includes('R')) {
    g.beginPath();
    g.moveTo(0, 0);
    g.quadraticCurveTo(3 * K, 0, 3 * K, 3.5 * K);
    g.stroke();
    head(3 * K, 4 * K, Math.PI / 2);
  }
}

/**
 * The static scene: ground, sparse surroundings, sidewalk, kerb, road and
 * markings. Drawn as vectors in scene units through the caller's transform.
 */
export function drawStaticScene(
  g: CanvasRenderingContext2D,
  G: JunctionGeometry,
  theme: SceneTheme,
  seedKey: string
): void {
  const P = PAL[theme];
  const r = rng(seedKey.charCodeAt(seedKey.length - 1) * 97 + seedKey.charCodeAt(0));
  g.fillStyle = P.ground as string;
  g.fillRect(0, 0, SZ, SZ);

  // Sparse surroundings: large lots, about 45% built, the rest open ground or a
  // small park. Nothing is drawn close to the road.
  const clearOf = (x: number, y: number, pad: number): boolean => {
    if (Math.hypot(x - C, y - C) < G.w + SW + pad + 24 * K) return false;
    return G.legs.every((L) => {
      const dx = x - G.cen[0];
      const dy = y - G.cen[1];
      const along = dx * L.u[0] + dy * L.u[1];
      if (along < 0) return true;
      return Math.abs(L.u[0] * dy - L.u[1] * dx) > G.w + SW + pad;
    });
  };

  const LOT = 60 * K;
  for (let y = 0; y < SZ; y += LOT) {
    for (let x = 0; x < SZ; x += LOT) {
      const roll = r();
      const corners: Vec[] = [
        [x + 8 * K, y + 8 * K],
        [x + LOT - 8 * K, y + 8 * K],
        [x + 8 * K, y + LOT - 8 * K],
        [x + LOT - 8 * K, y + LOT - 8 * K],
      ];
      if (!corners.every(([cx, cy]) => clearOf(cx, cy, 10 * K))) {
        if (roll < 0.35 && clearOf(x + LOT / 2, y + LOT / 2, 12 * K)) {
          tree(g, P, x + LOT / 2, y + LOT / 2, (5 + r() * 3) * K);
        }
        continue;
      }
      if (roll < 0.45) {
        const n = r() < 0.4 ? 2 : 1;
        for (let k = 0; k < n; k++) {
          const bw = (n === 2 ? 20 + r() * 6 : 30 + r() * 14) * K;
          const bh = (22 + r() * 18) * K;
          const bx = x + 8 * K + (n === 2 ? k * 26 * K : r() * (LOT - 16 * K - bw));
          const by = y + 8 * K + r() * (LOT - 16 * K - bh);
          g.fillStyle = P.shadow as string;
          rrect(g, bx + 2 * K, by + 2.5 * K, bw, bh, 2 * K);
          g.fill();
          const bld = P.bld as string[];
          g.fillStyle = bld[Math.floor(r() * bld.length)];
          rrect(g, bx, by, bw, bh, 2 * K);
          g.fill();
          g.strokeStyle = P.roofEdge as string;
          g.lineWidth = K;
          rrect(g, bx + 3 * K, by + 3 * K, bw - 6 * K, bh - 6 * K, 1.5 * K);
          g.stroke();
        }
      } else if (roll < 0.62) {
        g.fillStyle = P.park as string;
        rrect(g, x + 8 * K, y + 8 * K, LOT - 16 * K, LOT - 16 * K, 4 * K);
        g.fill();
        for (let k = 0; k < 3; k++) {
          tree(
            g,
            P,
            x + 16 * K + r() * (LOT - 32 * K),
            y + 16 * K + r() * (LOT - 32 * K),
            (4 + r() * 3) * K
          );
        }
      } else if (roll < 0.75) {
        tree(
          g,
          P,
          x + 14 * K + r() * (LOT - 28 * K),
          y + 14 * K + r() * (LOT - 28 * K),
          (4 + r() * 3) * K
        );
      }
    }
  }

  g.fillStyle = P.kerb as string;
  G.legs.forEach((L) => poly(g, legRect(G, L, G.w + SW + K)));
  poly(
    g,
    G.walk.map((c) => c.p)
  );
  g.fillStyle = P.walk as string;
  G.legs.forEach((L) => poly(g, legRect(G, L, G.w + SW)));
  poly(
    g,
    G.walk.map((c) => c.p)
  );
  g.fillStyle = P.road as string;
  G.legs.forEach((L) => poly(g, legRect(G, L, G.w)));
  poly(
    g,
    G.box.map((c) => c.p)
  );

  G.legs.forEach((L) => {
    const n = cw(L.u);
    const line = (
      off: number,
      from: number,
      to: number,
      color: string,
      wd: number,
      dash?: number[]
    ) => {
      g.strokeStyle = color;
      g.lineWidth = wd;
      g.lineCap = 'butt';
      g.setLineDash(dash ?? []);
      g.beginPath();
      const a = add(add(G.cen, mul(L.u, from)), mul(n, off));
      const b = add(add(G.cen, mul(L.u, to)), mul(n, off));
      g.moveTo(a[0], a[1]);
      g.lineTo(b[0], b[1]);
      g.stroke();
      g.setLineDash([]);
    };
    // double centre line
    line(-0.9 * K, L.stop, EDGE + 30 * K, P.center as string, 0.8 * K);
    line(0.9 * K, L.stop, EDGE + 30 * K, P.center as string, 0.8 * K);
    if (G.lanes > 1) {
      line(LW, L.stop + 4 * K, EDGE + 30 * K, P.lane as string, 0.9 * K, [6 * K, 6 * K]);
      line(-LW, L.cwE + 4 * K, EDGE + 30 * K, P.lane as string, 0.9 * K, [6 * K, 6 * K]);
    }
    line(G.w - K, L.stop, EDGE + 30 * K, P.lane as string, 0.6 * K);
    line(-(G.w - K), L.cwE, EDGE + 30 * K, P.lane as string, 0.6 * K);

    // zebra crossing
    g.fillStyle = P.cross as string;
    for (let o = -G.w + 2 * K; o < G.w - K; o += 3.6 * K) {
      const a = add(add(G.cen, mul(L.u, L.cwS)), mul(n, o));
      g.save();
      g.translate(a[0], a[1]);
      g.rotate(L.th);
      g.fillRect(0, 0, L.cwE - L.cwS, 1.8 * K);
      g.restore();
    }

    // lane arrows on the inbound lanes, just before the stop line
    for (let k = 0; k < G.lanes; k++) {
      const kinds = [...new Set(G.moves.filter((m) => m.a === L.i && m.k === k).map((m) => m.mv))];
      const p = add(add(G.cen, mul(L.u, L.stop + 22 * K)), mul(n, (k + 0.5) * LW));
      g.save();
      g.translate(p[0], p[1]);
      g.rotate(L.th + Math.PI);
      arrows(g, kinds, P.lane as string);
      g.restore();
    }
  });
}

/** The carriageway as a clip path: leg strips plus the junction box. Built once per geometry. */
const roadClips = new WeakMap<JunctionGeometry, Path2D>();

function roadClip(G: JunctionGeometry): Path2D {
  const cached = roadClips.get(G);
  if (cached) return cached;
  const path = new Path2D();
  for (const L of G.legs) {
    const n = cw(L.u);
    const a = G.cen;
    const b = add(G.cen, mul(L.u, EDGE + 40 * K));
    path.moveTo(a[0] + n[0] * G.w, a[1] + n[1] * G.w);
    path.lineTo(b[0] + n[0] * G.w, b[1] + n[1] * G.w);
    path.lineTo(b[0] - n[0] * G.w, b[1] - n[1] * G.w);
    path.lineTo(a[0] - n[0] * G.w, a[1] - n[1] * G.w);
    path.closePath();
  }
  const box = G.box.map((c) => c.p);
  if (box.length > 2) {
    path.moveTo(box[0][0], box[0][1]);
    for (let i = 1; i < box.length; i++) path.lineTo(box[i][0], box[i][1]);
    path.closePath();
  }
  roadClips.set(G, path);
  return path;
}

/**
 * One pre-rendered beam cone set per vehicle class and zoom level. Drawing a
 * sprite instead of building a gradient per vehicle per frame is what keeps a
 * hundred-plus vehicles inside the frame budget.
 */
const beamSprites = new Map<string, HTMLCanvasElement>();

function beamSprite(
  type: VehicleType,
  len: number,
  w: number,
  pxPerUnit: number
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const key = `${type}:${len}:${w}:${Math.round(pxPerUnit * 2)}`;
  const cached = beamSprites.get(key);
  if (cached) return cached;

  const spec = headlightSpec(type, len, w, SPEED_HIGH);
  const spanX = BEAM_HIGH * len;
  const halfY = spec.beamTip + 2;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(2, Math.ceil(spanX * pxPerUnit));
  canvas.height = Math.max(2, Math.ceil(halfY * 2 * pxPerUnit));
  const g = canvas.getContext('2d');
  if (!g) return null;
  g.scale(pxPerUnit, pxPerUnit);
  g.translate(0, halfY);
  const grad = g.createLinearGradient(0, 0, spanX, 0);
  grad.addColorStop(0, 'rgba(255,242,204,0.28)');
  grad.addColorStop(1, 'rgba(255,242,204,0)');
  g.fillStyle = grad;
  g.beginPath();
  g.moveTo(0, -spec.beamStart);
  g.lineTo(spanX, -spec.beamTip);
  g.lineTo(spanX, spec.beamTip);
  g.lineTo(0, spec.beamStart);
  g.closePath();
  g.fill();
  beamSprites.set(key, canvas);
  return canvas;
}

/** Draws every vehicle's beams, clipped to the carriageway and additive. */
function drawBeams(
  g: CanvasRenderingContext2D,
  vehicles: SceneVehicle[],
  G: JunctionGeometry,
  pxPerUnit: number
): void {
  g.save();
  g.clip(roadClip(G));
  g.globalCompositeOperation = 'lighter';
  for (const v of vehicles) {
    const sprite = beamSprite(v.type, v.len, v.w, pxPerUnit);
    if (!sprite) continue;
    const spec = headlightSpec(v.type, v.len, v.w, v.v);
    const spanX = BEAM_HIGH * v.len;
    const halfY = headlightSpec(v.type, v.len, v.w, SPEED_HIGH).beamTip + 2;
    g.save();
    g.translate(v.x, v.y);
    g.rotate(v.ang);
    for (const off of spec.lamps) {
      g.drawImage(sprite, v.len / 2, off - halfY, spanX * (spec.beamLength / spanX), halfY * 2);
    }
    g.restore();
  }
  g.restore();
}

function drawVehicle(
  g: CanvasRenderingContext2D,
  v: SceneVehicle,
  P: Record<string, string | string[]>,
  t: number,
  dark: boolean
): void {
  g.save();
  g.translate(v.x, v.y);
  g.rotate(v.ang);
  const L = v.len;
  const W = v.w;
  const glass = 'rgba(14,20,64,.78)';

  g.fillStyle = P.shadow as string;
  rrect(g, -L / 2 + 0.8 * K, -W / 2 + 1.2 * K, L, W, Math.min(2 * K, W / 3));
  g.fill();

  if (v.type === 'bike') {
    g.fillStyle = '#20263f';
    rrect(g, -L / 2, -0.7 * K, L, 1.4 * K, 0.7 * K);
    g.fill();
    g.fillStyle = v.color;
    g.beginPath();
    g.arc(-0.5 * K, 0, 1.6 * K, 0, 7);
    g.fill();
    if (dark) {
      g.fillStyle = '#ff3b5c';
      g.globalAlpha = v.brk ? 1 : 0.35;
      g.beginPath();
      g.arc(-L / 2, 0, 1.2 * K, 0, 7);
      g.fill();
      g.globalAlpha = 1;
      g.fillStyle = '#fff8e0';
      g.fillRect(L / 2 - 0.8 * K, -0.6 * K, 0.8 * K, 1.2 * K);
    }
    g.restore();
    return;
  }

  g.fillStyle = v.color;
  rrect(g, -L / 2, -W / 2, L, W, v.type === 'cng' ? 2.4 * K : 1.8 * K);
  g.fill();
  g.strokeStyle = 'rgba(10,14,44,.35)';
  g.lineWidth = 0.5 * K;
  g.stroke();

  if (v.type === 'bus') {
    g.fillStyle = glass;
    rrect(g, L / 2 - 3.2 * K, -W / 2 + 0.9 * K, 2.2 * K, W - 1.8 * K, 0.6 * K);
    g.fill();
    g.fillStyle = 'rgba(255,255,255,.35)';
    g.fillRect(-L / 2 + 2 * K, -W / 2 + 1.8 * K, L - 6.5 * K, W - 3.6 * K);
    g.fillStyle = 'rgba(14,20,64,.25)';
    for (let x = -L / 2 + 4 * K; x < L / 2 - 5 * K; x += 5 * K) {
      g.fillRect(x, -W / 2 + 1.8 * K, 0.5 * K, W - 3.6 * K);
    }
  } else if (v.type === 'truck') {
    g.fillStyle = 'rgba(255,255,255,.28)';
    rrect(g, -L / 2 + 0.8 * K, -W / 2 + 0.8 * K, L - 7 * K, W - 1.6 * K, 0.8 * K);
    g.fill();
    g.fillStyle = glass;
    rrect(g, L / 2 - 3.6 * K, -W / 2 + K, 2 * K, W - 2 * K, 0.5 * K);
    g.fill();
  } else if (v.type === 'cng') {
    g.fillStyle = '#123d2c';
    rrect(g, -L / 2 + 0.8 * K, -W / 2 + 0.7 * K, L - 3.4 * K, W - 1.4 * K, 1.6 * K);
    g.fill();
    g.fillStyle = 'rgba(255,255,255,.18)';
    rrect(g, -L / 2 + 1.6 * K, -W / 2 + 1.4 * K, L - 5.2 * K, W - 2.8 * K, K);
    g.fill();
  } else {
    g.fillStyle = glass;
    rrect(g, L * 0.12, -W / 2 + 0.9 * K, L * 0.18, W - 1.8 * K, 0.6 * K);
    g.fill();
    rrect(g, -L * 0.36, -W / 2 + 1.1 * K, L * 0.12, W - 2.2 * K, 0.5 * K);
    g.fill();
    g.fillStyle = 'rgba(255,255,255,.22)';
    rrect(g, -L * 0.22, -W / 2 + 1.2 * K, L * 0.32, W - 2.4 * K, 0.6 * K);
    g.fill();
  }

  if (v.type === 'EV') {
    const on = Math.floor(t * 8) % 2;
    g.fillStyle = '#e2588f';
    g.fillRect(-L * 0.05 - 0.6 * K, -W / 2 + 0.8 * K, 1.2 * K, W - 1.6 * K);
    g.fillRect(-L * 0.05 - 2 * K, -0.6 * K, 4 * K, 1.2 * K);
    g.fillStyle = on ? '#ff3b5c' : '#5b7bff';
    g.fillRect(L * 0.06, -W / 2, 1.4 * K, W / 2);
    g.fillStyle = on ? '#5b7bff' : '#ff3b5c';
    g.fillRect(L * 0.06, 0, 1.4 * K, W / 2);
    g.fillStyle = on ? 'rgba(255,59,92,.18)' : 'rgba(91,123,255,.18)';
    g.beginPath();
    g.arc(0, 0, 13 * K, 0, 7);
    g.fill();
  }

  if (!dark) {
    g.fillStyle = '#fff6d6';
    g.fillRect(L / 2 - 0.6 * K, -W / 2 + 0.6 * K, 0.6 * K, 1.2 * K);
    g.fillRect(L / 2 - 0.6 * K, W / 2 - 1.8 * K, 0.6 * K, 1.2 * K);
    g.fillStyle = v.brk ? '#ff3b5c' : 'rgba(180,40,60,.55)';
    g.fillRect(-L / 2, -W / 2 + 0.6 * K, 0.8 * K, 1.3 * K);
    g.fillRect(-L / 2, W / 2 - 1.9 * K, 0.8 * K, 1.3 * K);
    g.restore();
    return;
  }

  // Night: brighter lamps with a glow, and tail lights that read in a queue.
  const spec = headlightSpec(v.type, L, W, v.v);
  for (const off of spec.lamps) {
    g.fillStyle = '#fff8e0';
    g.globalAlpha = 0.5;
    g.beginPath();
    g.arc(L / 2 - 0.3 * K, off, 3 * K, 0, 7);
    g.fill();
    g.globalAlpha = 1;
    g.fillStyle = '#fff8e0';
    g.fillRect(L / 2 - 0.6 * K, off - 0.6 * K, 0.6 * K, 1.2 * K);
  }
  for (const side of [-1, 1]) {
    const ty = side * (W / 2 - 1.2 * K);
    g.fillStyle = '#ff3b5c';
    g.globalAlpha = v.brk ? 0.75 : 0.35;
    g.beginPath();
    g.arc(-L / 2, ty, (v.brk ? 3.2 : 2) * K, 0, 7);
    g.fill();
    g.globalAlpha = 1;
    g.fillStyle = v.brk ? '#ff3b5c' : 'rgba(255,59,92,.7)';
    g.fillRect(-L / 2, ty - 0.65 * K, 0.8 * K, 1.3 * K);
  }
  g.restore();
}

const HEAD_W = 12;
const HEAD_H = 32;
const LAMP = 8;
const ARROW_W = 10;
const ARROW_H = 12;

export interface HeadlightSpec {
  /** Lateral lamp offsets from the vehicle's centre line, in world units. */
  lamps: number[];
  /** Beam length in world units for the current speed. */
  beamLength: number;
  /** Beam half-width at the lamp and at the tip, in world units. */
  beamStart: number;
  beamTip: number;
}

/** Beam length in vehicle lengths when stopped and when moving. */
const BEAM_DIPPED = 1.2;
const BEAM_HIGH = 2.5;
/** Speeds over which the beam lengthens; between them it blends smoothly. */
const SPEED_LOW = 1;
const SPEED_HIGH = 5;
/** The cone widens by this factor over its length. */
const BEAM_SPREAD = 2.5;

const smooth = (t: number): number => t * t * (3 - 2 * t);

/**
 * Where a vehicle's lamps are and how long and wide its beams reach.
 *
 * The beam length follows speed continuously — a queue creeping forward must
 * not flicker between dipped and high — so it blends between the dipped and
 * high lengths rather than switching at a threshold.
 */
export function headlightSpec(
  type: VehicleType,
  len: number,
  w: number,
  speed: number
): HeadlightSpec {
  const twoLamps = type === 'car' || type === 'bus' || type === 'truck' || type === 'EV';
  const wide = type === 'bus' || type === 'truck' ? 1.15 : 1;
  const narrow = type === 'cng' || type === 'bike' ? 0.8 : 1;
  const t = Math.max(0, Math.min(1, (speed - SPEED_LOW) / (SPEED_HIGH - SPEED_LOW)));
  const beamStart = w * 0.16 * wide * narrow;
  return {
    lamps: twoLamps ? [-w * 0.34, w * 0.34] : [0],
    beamLength: len * (BEAM_DIPPED + (BEAM_HIGH - BEAM_DIPPED) * smooth(t)),
    beamStart,
    beamTip: beamStart * BEAM_SPREAD,
  };
}

const UNLIT: Record<SceneTheme, string> = { dark: '#232a5e', light: '#3a4278' };

function lamp(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  lit: string | null,
  unlit: string
): void {
  if (lit) {
    // soft glow ring behind the lit aspect
    g.fillStyle = lit;
    g.globalAlpha = 0.28;
    g.beginPath();
    g.arc(x + size / 2, y + size / 2, size * 0.95, 0, 7);
    g.fill();
    g.globalAlpha = 1;
  }
  g.fillStyle = lit ?? unlit;
  rrect(g, x, y, size, size, size * 0.3);
  g.fill();
}

/**
 * One upright three-aspect head, drawn in screen space so it keeps a constant
 * readable size whatever the zoom. Red on top, amber, green at the bottom; all
 * three are always present, and only the lit one is bright.
 */
function drawSignalHead(
  g: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  scale: number,
  theme: SceneTheme,
  main: 'G' | 'Y' | 'R',
  hasArrow: boolean,
  arrowLit: 'G' | 'Y' | null
): void {
  const unlit = UNLIT[theme];
  const w = HEAD_W * scale;
  const h = HEAD_H * scale;
  const x = cx - w / 2;
  const y = cy - h / 2;

  g.fillStyle = '#0b1036';
  rrect(g, x, y, w, h, 3 * scale);
  g.fill();
  g.strokeStyle = 'rgba(231,234,255,.7)';
  g.lineWidth = 1;
  rrect(g, x + 0.5, y + 0.5, w - 1, h - 1, 3 * scale);
  g.stroke();

  const lx = x + 2 * scale;
  const lit = { R: SIGC.R, Y: SIGC.Y, G: SIGC.G } as const;
  lamp(g, lx, y + 2 * scale, LAMP * scale, main === 'R' ? lit.R : null, unlit);
  lamp(g, lx, y + 12 * scale, LAMP * scale, main === 'Y' ? lit.Y : null, unlit);
  lamp(g, lx, y + 22 * scale, LAMP * scale, main === 'G' ? lit.G : null, unlit);

  // The right-turn aspect only exists while the protected RIGHT phase is
  // running. An unlit fourth slot read as a broken lamp, so nothing is drawn
  // beside the head until there is something to show.
  if (!hasArrow || !arrowLit) return;

  const ax = x + w + 2 * scale;
  const ay = cy - (ARROW_H * scale) / 2;
  const s = scale;
  g.fillStyle = '#0b1036';
  rrect(g, ax, ay, ARROW_W * s, ARROW_H * s, 3 * s);
  g.fill();
  g.strokeStyle = 'rgba(231,234,255,.7)';
  g.lineWidth = 1;
  rrect(g, ax + 0.5, ay + 0.5, ARROW_W * s - 1, ARROW_H * s - 1, 3 * s);
  g.stroke();
  lamp(g, ax + 1 * s, ay + 1 * s, (ARROW_W - 2) * s, lit[arrowLit], unlit);

  const midY = ay + (ARROW_H * s) / 2;
  g.strokeStyle = '#0b1036';
  g.lineWidth = 1.4 * s;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(ax + 2.5 * s, midY);
  g.lineTo(ax + 7 * s, midY);
  g.moveTo(ax + 5 * s, midY - 2 * s);
  g.lineTo(ax + 7 * s, midY);
  g.lineTo(ax + 5 * s, midY + 2 * s);
  g.stroke();
}

function drawPedestrian(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  moving: boolean,
  seed: number,
  simT: number,
  P: Record<string, string | string[]>
): void {
  const body = P.label as string;
  g.fillStyle = body;
  g.strokeStyle = body;
  g.lineWidth = 1.6 * K;
  g.lineCap = 'round';
  g.beginPath();
  g.arc(x, y - 4.4 * K, 1.9 * K, 0, 7);
  g.fill();
  g.beginPath();
  g.moveTo(x, y - 2.6 * K);
  g.lineTo(x, y + 1.4 * K);
  g.stroke();
  const swing = moving ? Math.sin(seed + simT * 9) * 2.4 * K : 1.4 * K;
  g.beginPath();
  g.moveTo(x, y + 1.4 * K);
  g.lineTo(x - swing, y + 4.6 * K);
  g.moveTo(x, y + 1.4 * K);
  g.lineTo(x + swing, y + 4.6 * K);
  g.stroke();
}

export interface HeadSignal {
  leg: number;
  name: string;
  /** Which of the three main lamps is lit. */
  main: 'G' | 'Y' | 'R';
  /** False when the approach has no right-turn movement, so no fourth lamp. */
  hasArrow: boolean;
  /** The right-turn aspect: lit green or amber, otherwise dark. */
  arrowLit: 'G' | 'Y' | null;
}

/**
 * What every signal head on the junction shows for one controller state.
 *
 * The stop bar, the head and the right-hand panel all read this, so they can
 * never disagree. An approach's three-aspect head follows its through/left
 * movement; the right-turn lamp is only ever lit while the protected RIGHT
 * phase is running, and stays dark otherwise rather than showing red.
 */
export function headSignals(
  def: JunctionDef,
  G: JunctionGeometry,
  phase: number,
  interval: string
): HeadSignal[] {
  return G.legs.map((L) => {
    const throughLeft =
      G.moves.find((m) => m.a === L.i && m.mv !== 'R') ?? G.moves.find((m) => m.a === L.i);
    const right = G.moves.find((m) => m.a === L.i && m.mv === 'R');
    const main = throughLeft ? signalFor(def, phase, interval, throughLeft) : 'R';
    const rightSignal = right ? signalFor(def, phase, interval, right) : 'R';
    return {
      leg: L.i,
      name: L.name,
      main,
      hasArrow: Boolean(right),
      arrowLit: rightSignal === 'G' || rightSignal === 'Y' ? rightSignal : null,
    };
  });
}

/** The signal a movement is showing, from the database phases and the controller. */
export function signalFor(
  def: JunctionDef,
  phase: number,
  interval: string,
  move: { a: number; mv: string }
): 'G' | 'Y' | 'R' {
  const ph = def.phases[phase];
  const served = ph?.moves.some((m) => m[0] === move.a && (m[1] === '*' || m[1] === move.mv));
  if (!served) return 'R';
  return interval === 'G' ? 'G' : interval === 'Y' ? 'Y' : 'R';
}

/**
 * Draws one frame. The scene covers the longer side of the canvas, so there
 * are never blank bands; the shorter side is cropped.
 */
export function drawScene(
  canvas: HTMLCanvasElement,
  G: JunctionGeometry,
  def: JunctionDef,
  S: SceneState,
  opts: SceneOptions
): void {
  const g = canvas.getContext('2d');
  if (!g) return;
  const P = PAL[opts.theme];
  const base = Math.max(canvas.width, canvas.height) / SZ;
  const v = opts.view;
  const sc = base * v.z;
  const tx = canvas.width / 2 - v.cx * sc;
  const ty = canvas.height / 2 - v.cy * sc;

  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = P.ground as string;
  g.fillRect(0, 0, canvas.width, canvas.height);

  g.setTransform(sc, 0, 0, sc, tx, ty);
  drawStaticScene(g, G, opts.theme, def.code);

  // Beams go under the stop bars and the vehicle bodies, so signal colours
  // stay pure and light never covers another car's body.
  if (opts.theme === 'dark') drawBeams(g, S.vehicles, G, sc);

  // One source for the stop bar, the heads and the panel, so they cannot disagree.
  const heads = headSignals(def, G, S.phase, S.interval);

  for (const L of G.legs) {
    const sig = heads[L.i].main;
    const n = cw(L.u);

    // stop bar across the inbound lanes, coloured by the through/left signal
    const a = add(add(G.cen, mul(L.u, L.stop)), mul(n, 0.8 * K));
    const b = add(add(G.cen, mul(L.u, L.stop)), mul(n, G.w - K));
    g.strokeStyle = SIGC[sig];
    g.lineWidth = 2.2 * K;
    g.lineCap = 'butt';
    g.beginPath();
    g.moveTo(a[0], a[1]);
    g.lineTo(b[0], b[1]);
    g.stroke();

    if (opts.detectors) {
      for (let k = 0; k < G.lanes; k++) {
        const laneId = G.lanes === 1 ? L.i : L.i * 2 + k;
        const stopS = G.moves.find((m) => m.a === L.i)?.stopS ?? 0;
        const occupied = S.vehicles.some(
          (veh) => veh.legA === L.i && veh.laneId === laneId && veh.s > stopS - 40 * K
        );
        const p0 = add(add(G.cen, mul(L.u, L.stop + 6 * K)), mul(n, (k + 0.5) * LW));
        g.save();
        g.translate(p0[0], p0[1]);
        g.rotate(L.th);
        g.fillStyle = occupied ? 'rgba(63,207,182,.16)' : 'transparent';
        g.fillRect(0, -LW / 2 + 1.5 * K, 30 * K, LW - 3 * K);
        g.strokeStyle = occupied
          ? '#3fcfb6'
          : opts.theme === 'dark'
            ? 'rgba(143,160,230,.45)'
            : 'rgba(255,255,255,.6)';
        g.setLineDash([2.5 * K, 2 * K]);
        g.lineWidth = 0.8 * K;
        g.strokeRect(0, -LW / 2 + 1.5 * K, 30 * K, LW - 3 * K);
        g.setLineDash([]);
        g.restore();
      }
    }
  }

  if (opts.paths) {
    for (const m of G.moves) {
      g.strokeStyle =
        m.mv === 'T'
          ? 'rgba(63,207,182,.85)'
          : m.mv === 'L'
            ? 'rgba(242,193,75,.85)'
            : 'rgba(232,138,198,.85)';
      g.lineWidth = 0.8 * K;
      g.beginPath();
      m.pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
      g.stroke();
    }
  }

  // pedestrians on their crossing
  const crossingAt = (L: JunctionGeometry['legs'][number]) => (L.cwS + L.cwE) / 2;
  for (const ped of S.peds) {
    const L = G.legs[ped.leg];
    if (!L) continue;
    const n = cw(L.u);
    const lateral = ped.dir * (ped.t * 2 - 1) * (G.w + SW * 0.5);
    const p = add(add(G.cen, mul(L.u, crossingAt(L) + ped.off * K)), mul(n, lateral));
    drawPedestrian(g, p[0], p[1], true, ped.off, S.simT, P);
  }
  if (S.pedPending || S.pedActive) {
    const L = G.legs[S.pedSide];
    if (L) {
      const n = cw(L.u);
      for (const e of [-1, 1]) {
        const p = add(add(G.cen, mul(L.u, crossingAt(L))), mul(n, (G.w + SW * 0.5) * e));
        drawPedestrian(g, p[0], p[1], S.pedActive, e * 7, S.simT, P);
      }
    }
  }

  for (const veh of S.vehicles) drawVehicle(g, veh, P, S.simT, opts.theme === 'dark');

  // screen-space overlays keep a fixed size while the scene zooms
  g.setTransform(base, 0, 0, base, 0, 0);
  const toScreen = (p: Vec): Vec => [(p[0] * sc + tx) / base, (p[1] * sc + ty) / base];

  // Signal heads: upright, constant size, anchored on the left kerb beside the
  // stop line and pushed outward so they never sit on the carriageway.
  const headScale = 1 + 0.5 * Math.max(0, Math.min(1, (v.z - 1) / 5));
  for (const L of G.legs) {
    const head = heads[L.i];
    const n = cw(L.u);
    const anchor = add(add(G.cen, mul(L.u, L.stop + 2 * K)), mul(n, G.w + SW * 0.3));
    const as = toScreen(anchor);
    // Push the head off the carriageway by exactly its own half-extent in the
    // outward direction, so it sits against the kerb without overlapping the road.
    const nsx = n[0];
    const nsy = n[1];
    const halfW = (HEAD_W * headScale) / 2;
    const halfH = (HEAD_H * headScale) / 2;
    const push = halfW * Math.abs(nsx) + halfH * Math.abs(nsy);
    const cx = as[0] + nsx * push;
    const cy = as[1] + nsy * push;

    drawSignalHead(g, cx, cy, headScale, opts.theme, head.main, head.hasArrow, head.arrowLit);
  }

  if (opts.labels) {
    for (const L of G.legs) {
      const q = S.queues[L.i] ?? 0;
      const anchor = add(
        add(G.cen, mul(L.u, Math.min(EDGE - 26 * K, L.stop + (120 * K) / v.z))),
        mul(ccw(L.u), G.w + SW + (14 * K) / v.z)
      );
      const p = toScreen(anchor);
      const text = `${L.name}  ${q}`;
      g.font = `600 ${9 * K}px "JetBrains Mono", monospace`;
      const width = g.measureText(text).width + 12 * K;
      g.fillStyle = P.shadow as string;
      rrect(g, p[0] - width / 2 + K, p[1] - 6 * K, width, 13 * K, 2 * K);
      g.fill();
      g.fillStyle = P.tag as string;
      rrect(g, p[0] - width / 2, p[1] - 7 * K, width, 13 * K, 2 * K);
      g.fill();
      g.fillStyle = q > 12 ? '#e2588f' : q > 6 ? '#f2c14b' : '#3fcfb6';
      g.beginPath();
      g.arc(p[0] - width / 2 + 5 * K, p[1] - 0.5 * K, 2.2 * K, 0, 7);
      g.fill();
      g.fillStyle = P.label as string;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(text, p[0] + 3 * K, p[1] - 0.2 * K);
    }
  }

  // compass
  g.fillStyle = P.tag as string;
  rrect(g, 10 * K, 10 * K, 22 * K, 26 * K, 3 * K);
  g.fill();
  g.fillStyle = '#e2588f';
  g.beginPath();
  g.moveTo(21 * K, 13.5 * K);
  g.lineTo(25 * K, 21 * K);
  g.lineTo(17 * K, 21 * K);
  g.closePath();
  g.fill();
  g.fillStyle = P.label as string;
  g.font = `700 ${8 * K}px "JetBrains Mono", monospace`;
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  g.fillText('N', 21 * K, 32 * K);
}
