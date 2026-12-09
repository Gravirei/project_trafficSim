/**
 * Canvas drawing for the marketing page's pixel scenes. Every canvas is drawn
 * at a small logical size and scaled up by CSS with `image-rendering: pixelated`,
 * so the art stays crisp at any width.
 *
 * Client-only: these functions touch `document` and a 2D context.
 */

import { APPROACHES, CAR_COLORS, rng, type Approach, type Junction } from './junction';

/* ------------------------------------------------------------------ */
/* Top-down junction, 128 × 128                                        */
/* ------------------------------------------------------------------ */

export const JUNCTION_SIZE = 128;

const OVERFLOW_MARKER: Record<Approach, readonly [number, number]> = {
  N: [66, 0],
  S: [58, 126],
  W: [0, 58],
  E: [126, 66],
};

/** The static city block, roads and crosswalks. Drawn once and blitted per frame. */
export function makeBackground(seed: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = JUNCTION_SIZE;
  const g = c.getContext('2d');
  if (!g) return c;
  const r = rng(seed);

  g.fillStyle = '#1b2468';
  g.fillRect(0, 0, 128, 128);

  const blocks: readonly (readonly [number, number])[] = [
    [0, 0],
    [78, 0],
    [0, 78],
    [78, 78],
  ];
  for (const [bx, by] of blocks) {
    g.fillStyle = '#2b3a92';
    g.fillRect(bx + 2, by + 2, 46, 46);
    g.fillStyle = '#34459f';
    g.fillRect(bx + 6, by + 6, 17, 17);
    g.fillRect(bx + 26, by + 6, 17, 24);
    g.fillRect(bx + 6, by + 27, 17, 17);
    g.fillRect(bx + 26, by + 33, 17, 11);
    for (let k = 0; k < 26; k++) {
      const x = bx + 7 + Math.floor(r() * 36);
      const y = by + 7 + Math.floor(r() * 36);
      g.fillStyle = r() < 0.6 ? '#f2d06b' : '#a6f0e6';
      g.globalAlpha = 0.55 + r() * 0.45;
      g.fillRect(x, y, 1, 1);
    }
    g.globalAlpha = 1;
    for (let k = 0; k < 3; k++) {
      g.fillStyle = '#4fbfae';
      g.fillRect(bx + 4 + Math.floor(r() * 40), by + 3 + Math.floor(r() * 2) * 41, 2, 2);
    }
  }

  g.fillStyle = '#4357b8';
  g.fillRect(50, 0, 28, 128);
  g.fillRect(0, 50, 128, 28);

  g.fillStyle = '#121947';
  g.fillRect(54, 0, 20, 128);
  g.fillRect(0, 54, 128, 20);

  g.fillStyle = '#5868c4';
  for (let y = 0; y < 128; y += 6) if (y < 48 || y > 78) g.fillRect(64, y, 1, 3);
  for (let x = 0; x < 128; x += 6) if (x < 48 || x > 78) g.fillRect(x, 64, 3, 1);

  g.fillStyle = '#6a79cf';
  for (let i = 0; i < 20; i += 3) {
    g.fillRect(54 + i, 47, 2, 4);
    g.fillRect(54 + i, 77, 2, 4);
    g.fillRect(47, 54 + i, 4, 2);
    g.fillRect(77, 54 + i, 4, 2);
  }

  return c;
}

type Rect = readonly [number, number, number, number];

/** Left-hand traffic: each inbound lane sits on the driver's left. */
function carRect(a: Approach, d: number): Rect {
  switch (a) {
    case 'N':
      return [66, Math.round(52 - d - 6), 4, 6];
    case 'S':
      return [58, Math.round(76 + d), 4, 6];
    case 'W':
      return [Math.round(52 - d - 6), 58, 6, 4];
    case 'E':
      return [Math.round(76 + d), 66, 6, 4];
  }
}

function drawCar(g: CanvasRenderingContext2D, a: Approach, d: number, color: string): void {
  const [x, y, w, h] = carRect(a, d);
  g.fillStyle = color;
  g.fillRect(x, y, w, h);
  g.fillStyle = 'rgba(20,27,82,.75)';
  if (w === 4) g.fillRect(x + 1, a === 'N' ? y + 4 : y + 1, 2, 1);
  else g.fillRect(a === 'W' ? x + 4 : x + 1, y + 1, 1, 2);
}

function lampColor(j: Junction, i: number): string {
  if (j.phase !== i) return '#e2588f';
  return j.interval === 'G' ? '#a6f0e6' : j.interval === 'Y' ? '#f2d06b' : '#e2588f';
}

export function drawJunction(canvas: HTMLCanvasElement, j: Junction, bg: HTMLCanvasElement): void {
  const g = canvas.getContext('2d');
  if (!g) return;
  g.imageSmoothingEnabled = false;
  g.drawImage(bg, 0, 0);

  g.fillStyle = lampColor(j, 0);
  g.fillRect(64, 52, 10, 2);
  g.fillStyle = lampColor(j, 1);
  g.fillRect(76, 64, 2, 10);
  g.fillStyle = lampColor(j, 2);
  g.fillRect(54, 74, 10, 2);
  g.fillStyle = lampColor(j, 3);
  g.fillRect(50, 54, 2, 10);

  for (const car of j.crossing) drawCar(g, car.a, car.d, car.c);

  for (const a of APPROACHES) {
    j.q[a].forEach((car, i) => {
      if (i < 7) drawCar(g, a, car.d, car.c);
    });
    if (j.q[a].length - 7 > 0) {
      const [x, y] = OVERFLOW_MARKER[a];
      g.fillStyle = '#e88ac6';
      const vertical = a === 'N' || a === 'S';
      g.fillRect(x, y, vertical ? 4 : 2, vertical ? 2 : 4);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Side-view street, 200 × 118                                         */
/* ------------------------------------------------------------------ */

export const HERO_W = 200;
export const HERO_H = 118;
const ROAD_Y = 96;
const STOP_X = 128;

export const HERO_DURATIONS = { G: 4.5, Y: 1.2, R: 4 } as const;
export type HeroSignal = keyof typeof HERO_DURATIONS;

const NEXT_SIGNAL: Record<HeroSignal, HeroSignal> = { G: 'Y', Y: 'R', R: 'G' };
const SKY_BANDS = ['#16205f', '#1a2569', '#1e2b74', '#23327f', '#2a3a8c'];
const LIT_LAMP: Record<HeroSignal, readonly [number, string]> = {
  R: [0, '#e2588f'],
  Y: [1, '#f2d06b'],
  G: [2, '#a6f0e6'],
};

export interface HeroCar {
  x: number;
  v: number;
  c: string;
}

/**
 * The night street behind the adaptive pitch. Its signal and queue drive the
 * readout on the left of the same section, so the numbers are read off this
 * scene rather than invented.
 */
export class HeroStreet {
  readonly stars: readonly (readonly [number, number, number])[];
  readonly backSkyline: readonly (readonly [number, number, number])[];
  readonly frontSkyline: readonly (readonly [number, number, number, number])[];

  signal: HeroSignal = 'G';
  signalTime = 0;
  cars: HeroCar[] = [];
  private spawn = 0;

  constructor(seed = 3) {
    const r = rng(seed);
    this.stars = Array.from({ length: 34 }, () => [
      Math.floor(r() * HERO_W),
      Math.floor(r() * 60),
      r(),
    ]);

    const back: [number, number, number][] = [];
    const front: [number, number, number, number][] = [];
    for (let x = 0; x < HERO_W;) {
      const w = 10 + Math.floor(r() * 16);
      back.push([x, 38 + Math.floor(r() * 26), w]);
      x += w;
    }
    for (let x = -4; x < HERO_W;) {
      const w = 14 + Math.floor(r() * 18);
      front.push([x, 52 + Math.floor(r() * 22), w, r()]);
      x += w + Math.floor(r() * 4);
    }
    this.backSkyline = back;
    this.frontSkyline = front;
  }

  step(dt: number): void {
    this.signalTime += dt;
    if (this.signalTime > HERO_DURATIONS[this.signal]) {
      this.signal = NEXT_SIGNAL[this.signal];
      this.signalTime = 0;
    }

    this.spawn -= dt;
    if (this.spawn <= 0) {
      this.cars.push({
        x: -16,
        v: 0,
        c: CAR_COLORS[Math.floor(Math.random() * CAR_COLORS.length)],
      });
      this.spawn = 0.9 + Math.random() * 1.4;
    }

    this.cars.sort((a, b) => b.x - a.x);
    this.cars.forEach((car, i) => {
      let limit = Infinity;
      if (this.signal !== 'G' && car.x + 14 <= STOP_X + 1) limit = STOP_X - 14;
      if (i > 0) limit = Math.min(limit, this.cars[i - 1].x - 17);
      car.v = car.x + 6 >= limit ? 0 : 34;
      car.x = Math.min(car.x + car.v * dt, Math.max(car.x, limit));
    });
    this.cars = this.cars.filter((c) => c.x < HERO_W + 20);
  }

  waiting(): number {
    return this.cars.filter((c) => c.v === 0 && c.x < STOP_X).length;
  }

  /** Seconds until this approach is released again; 0 while it is green. */
  secondsToGreen(): number {
    if (this.signal === 'G') return 0;
    if (this.signal === 'Y') {
      return HERO_DURATIONS.Y - this.signalTime + HERO_DURATIONS.R;
    }
    return HERO_DURATIONS.R - this.signalTime;
  }

  draw(g: CanvasRenderingContext2D, time: number): void {
    SKY_BANDS.forEach((c, i) => {
      g.fillStyle = c;
      g.fillRect(0, i * 14, HERO_W, 14);
    });
    g.fillStyle = '#2f409a';
    g.fillRect(0, 70, HERO_W, 30);

    for (const [x, y, p] of this.stars) {
      g.fillStyle = '#fff';
      g.globalAlpha = 0.35 + 0.65 * Math.abs(Math.sin(time / 900 + p * 9));
      g.fillRect(x, y, 1, 1);
    }
    g.globalAlpha = 1;

    g.fillStyle = '#ffffff';
    for (const [x, y] of [
      [24, 14],
      [150, 8],
    ]) {
      g.fillRect(x - 2, y, 5, 1);
      g.fillRect(x, y - 2, 1, 5);
    }

    g.fillStyle = '#b9b7f3';
    for (let y = -15; y <= 15; y++) {
      for (let x = -15; x <= 15; x++) {
        if (x * x + y * y <= 225) g.fillRect(160 + x, 34 + y, 1, 1);
      }
    }
    g.fillStyle = '#16205f';
    for (let k = 0; k < 4; k++) g.fillRect(145, 38 + k * 4, 12 - k * 2, 1);

    g.fillStyle = '#34479f';
    for (const [x, y, w] of this.backSkyline) g.fillRect(x, y, w, ROAD_Y - y);
    for (const [x, y, w, p] of this.frontSkyline) {
      g.fillStyle = '#28378a';
      g.fillRect(x, y, w, ROAD_Y - y);
      g.fillStyle = '#a6f0e6';
      for (let wy = y + 4; wy < ROAD_Y - 8; wy += 6) {
        for (let wx = x + 3; wx < x + w - 3; wx += 5) {
          if ((wx * 7 + wy * 13 + Math.floor(p * 50)) % 5 < 2) {
            g.globalAlpha = 0.6;
            g.fillRect(wx, wy, 2, 2);
          }
        }
      }
      g.globalAlpha = 1;
    }

    g.fillStyle = '#a6f0e6';
    g.fillRect(0, ROAD_Y - 3, HERO_W, 2);
    g.fillStyle = '#4357b8';
    g.fillRect(0, ROAD_Y - 1, HERO_W, 2);
    g.fillStyle = '#121947';
    g.fillRect(0, ROAD_Y + 1, HERO_W, HERO_H - ROAD_Y);
    g.fillStyle = '#4f60bf';
    for (let x = 2; x < HERO_W; x += 10) g.fillRect(x, ROAD_Y + 11, 5, 1);
    g.fillStyle = '#e88ac6';
    g.fillRect(STOP_X + 1, ROAD_Y + 2, 1, 8);

    g.fillStyle = '#e88ac6';
    for (const x of [12, 46, 88, 176]) {
      g.fillRect(x, ROAD_Y - 6, 1, 3);
      g.fillRect(x - 1, ROAD_Y - 7, 3, 1);
    }

    g.fillStyle = '#8b97e6';
    g.fillRect(STOP_X + 6, ROAD_Y - 34, 2, 33);
    g.fillStyle = '#0f1546';
    g.fillRect(STOP_X + 3, ROAD_Y - 48, 8, 18);
    g.fillStyle = '#8b97e6';
    g.fillRect(STOP_X + 3, ROAD_Y - 48, 8, 1);

    const [lit, color] = LIT_LAMP[this.signal];
    for (let k = 0; k < 3; k++) {
      g.fillStyle = k === lit ? color : '#2a3478';
      g.fillRect(STOP_X + 5, ROAD_Y - 46 + k * 5, 4, 4);
    }
    g.fillStyle = color;
    g.globalAlpha = 0.25;
    g.fillRect(STOP_X + 3, ROAD_Y - 47 + lit * 5, 8, 6);
    g.globalAlpha = 1;

    const waiting = this.waiting();
    if (waiting) {
      g.fillStyle = '#e88ac6';
      g.fillRect(STOP_X - 30, ROAD_Y - 20, 26, 9);
      g.fillStyle = '#16205f';
      for (let k = 0; k < Math.min(waiting, 5); k++) {
        g.fillRect(STOP_X - 28 + k * 5, ROAD_Y - 18, 3, 5);
      }
    }

    for (const car of this.cars) {
      const x = Math.round(car.x);
      const y = ROAD_Y + 2;
      g.fillStyle = car.c;
      g.fillRect(x + 3, y, 8, 3);
      g.fillRect(x, y + 3, 14, 4);
      g.fillStyle = '#16205f';
      g.fillRect(x + 4, y + 1, 2, 2);
      g.fillRect(x + 8, y + 1, 2, 2);
      g.fillStyle = '#0b1040';
      g.fillRect(x + 2, y + 7, 3, 2);
      g.fillRect(x + 9, y + 7, 3, 2);
      g.fillStyle = '#f2d06b';
      g.fillRect(x + 13, y + 4, 1, 1);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Big signal head, 44 × 104                                           */
/* ------------------------------------------------------------------ */

export const SIGNAL_W = 44;
export const SIGNAL_H = 104;

export type SignalLamp = 'r' | 'y' | 'g';

const LAMP_COLOR: Record<SignalLamp, string> = {
  r: '#e2588f',
  y: '#f2d06b',
  g: '#6fe3b4',
};

function disc(
  g: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  color: string,
  alpha = 1,
  checker = false
): void {
  g.fillStyle = color;
  g.globalAlpha = alpha;
  for (let y = -r; y <= r; y++) {
    for (let x = -r; x <= r; x++) {
      if (x * x + y * y > r * r + r * 0.6) continue;
      if (checker && (x + y) & 1) continue;
      g.fillRect(cx + x, cy + y, 1, 1);
    }
  }
  g.globalAlpha = 1;
}

export function drawSignal(g: CanvasRenderingContext2D, current: SignalLamp): void {
  g.clearRect(0, 0, SIGNAL_W, SIGNAL_H);

  g.fillStyle = '#2b3577';
  g.fillRect(19, 76, 6, 28);
  g.fillStyle = '#3c4a96';
  g.fillRect(19, 76, 2, 28);

  g.fillStyle = '#3c4a96';
  g.fillRect(6, 2, 32, 76);
  g.fillRect(4, 4, 36, 72);
  g.fillRect(5, 3, 34, 74);
  g.fillStyle = '#141a45';
  g.fillRect(7, 4, 30, 72);
  g.fillRect(6, 6, 32, 68);
  g.fillStyle = '#1b2257';
  g.fillRect(7, 5, 3, 70);

  (['r', 'y', 'g'] as const).forEach((k, i) => {
    const cy = 17 + i * 23;
    const on = k === current;
    g.fillStyle = '#0c1036';
    g.fillRect(10, cy - 12, 24, 2);
    if (on) {
      disc(g, 22, cy, 14, LAMP_COLOR[k], 0.35, true);
      disc(g, 22, cy, 12, LAMP_COLOR[k], 0.25);
    }
    disc(g, 22, cy, 9, on ? LAMP_COLOR[k] : '#232a5e');
    if (on) {
      g.fillStyle = '#ffffff';
      g.globalAlpha = 0.7;
      g.fillRect(18, cy - 5, 3, 2);
      g.fillRect(17, cy - 3, 2, 2);
      g.globalAlpha = 1;
    } else {
      g.fillStyle = '#2c3470';
      g.fillRect(18, cy - 5, 3, 1);
    }
  });
}
