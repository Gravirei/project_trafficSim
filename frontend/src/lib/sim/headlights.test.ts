import { describe, expect, it } from 'vitest';
import { buildJunctionGeometry } from './junctionGeometry';
import { drawScene, headlightSpec, type SceneState, type SceneVehicle } from './render-scene';
import type { JunctionDef, VehicleType } from './types';

const TWO_LAMP: VehicleType[] = ['car', 'bus', 'truck', 'EV'];
const ONE_LAMP: VehicleType[] = ['cng', 'bike'];

describe('headlightSpec', () => {
  it('gives car, bus, truck and EV two lamps at the front corners', () => {
    for (const type of TWO_LAMP) {
      const spec = headlightSpec(type, 30, 14, 0);
      expect(spec.lamps).toHaveLength(2);
      expect(spec.lamps[0]).toBeLessThan(0);
      expect(spec.lamps[1]).toBeGreaterThan(0);
      expect(spec.lamps[0]).toBeCloseTo(-spec.lamps[1], 6);
    }
  });

  it('gives CNG and bike one centre lamp', () => {
    for (const type of ONE_LAMP) {
      const spec = headlightSpec(type, 21, 13, 0);
      expect(spec.lamps).toEqual([0]);
    }
  });

  it('makes the moving beam longer than the stopped one', () => {
    for (const type of [...TWO_LAMP, ...ONE_LAMP]) {
      const stopped = headlightSpec(type, 30, 14, 0);
      const moving = headlightSpec(type, 30, 14, 20);
      expect(moving.beamLength).toBeGreaterThan(stopped.beamLength);
      expect(stopped.beamLength).toBeCloseTo(30 * 1.2, 5);
      expect(moving.beamLength).toBeCloseTo(30 * 2.5, 5);
    }
  });

  it('changes the beam length continuously with speed', () => {
    let previous = headlightSpec('car', 30, 14, 0).beamLength;
    for (let speed = 0.25; speed <= 8; speed += 0.25) {
      const length = headlightSpec('car', 30, 14, speed).beamLength;
      // No step larger than a quarter of a vehicle length between samples a
      // quarter of a unit apart: a queue creeping forward must not flicker.
      expect(length - previous).toBeLessThan(30 * 0.2);
      expect(length).toBeGreaterThanOrEqual(previous - 1e-9);
      previous = length;
    }
  });

  it('widens the cone by about 2.5x over its length', () => {
    const spec = headlightSpec('car', 30, 14, 10);
    expect(spec.beamTip / spec.beamStart).toBeCloseTo(2.5, 5);
  });

  it('gives bus and truck slightly wider beams than a car', () => {
    const car = headlightSpec('car', 30, 14, 10);
    for (const type of ['bus', 'truck'] as VehicleType[]) {
      const spec = headlightSpec(type, 47, 16, 10);
      // normalised by width, the bus and truck cones are wider
      expect(spec.beamStart / 16).toBeGreaterThan(car.beamStart / 14);
    }
  });

  it('gives CNG and bike a narrower beam than a car', () => {
    const car = headlightSpec('car', 30, 14, 10);
    for (const type of ONE_LAMP) {
      const spec = headlightSpec(type, 21, 13, 10);
      expect(spec.beamStart / 13).toBeLessThan(car.beamStart / 14);
    }
  });
});

/* ------------------------------------------------------------------ */
/* Render: beams exist only in the dark theme                          */
/* ------------------------------------------------------------------ */

const DEF = {
  id: 'osm1',
  code: 'T14',
  name: 'Jalaluddin Ahmad Road',
  shape: 'cross',
  legs: [19, 101, 198, 279],
  legNames: ['N', 'E', 'S', 'W'],
  hw: 34,
  phases: [
    {
      name: 'N · S THROUGH + LEFT',
      short: 'N · S·T+L',
      dur: 'thru',
      moves: [
        [0, 'T'],
        [2, 'T'],
      ],
    },
  ],
} as unknown as JunctionDef;

const VEHICLES: SceneVehicle[] = [
  {
    x: 450,
    y: 300,
    ang: 0,
    v: 20,
    len: 30,
    w: 14,
    type: 'car',
    color: '#fff',
    brk: false,
    legA: 0,
    laneId: 0,
    s: 10,
  },
  {
    x: 450,
    y: 200,
    ang: 0,
    v: 0,
    len: 21,
    w: 13,
    type: 'cng',
    color: '#3fbf6a',
    brk: true,
    legA: 0,
    laneId: 0,
    s: 20,
  },
];

const STATE: SceneState = {
  vehicles: VEHICLES,
  peds: [],
  phase: 0,
  interval: 'G',
  simT: 0,
  queues: [0, 0, 0, 0],
  pedActive: false,
  pedSide: 0,
  pedPending: false,
};

/**
 * jsdom has no Path2D and no canvas 2D context, so both are stubbed. The same
 * spy backs the scene canvas and the beam sprites, so every beam drawn on the
 * scene is counted.
 */
function stubDom() {
  const calls = { gradient: 0, drawImage: 0 };
  const gradient = { addColorStop: () => {} };
  const ctx = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === 'createLinearGradient')
          return () => {
            calls.gradient++;
            return gradient;
          };
        if (prop === 'drawImage')
          return () => {
            calls.drawImage++;
          };
        if (prop === 'measureText') return () => ({ width: 10 });
        return () => {};
      },
      set() {
        return true;
      },
    }
  ) as unknown as CanvasRenderingContext2D;
  const canvas = () =>
    ({ width: 800, height: 800, getContext: () => ctx }) as unknown as HTMLCanvasElement;

  const previousPath2D = (globalThis as { Path2D?: unknown }).Path2D;
  (globalThis as { Path2D?: unknown }).Path2D = class {
    moveTo() {}
    lineTo() {}
    closePath() {}
  };

  const previousCreate = document.createElement.bind(document);
  document.createElement = ((tag: string) =>
    tag === 'canvas' ? canvas() : previousCreate(tag)) as typeof document.createElement;

  return {
    calls,
    canvas,
    restore: () => {
      (globalThis as { Path2D?: unknown }).Path2D = previousPath2D;
      document.createElement = previousCreate;
    },
  };
}

const OPTIONS = {
  view: { z: 1, cx: 450, cy: 450 },
  labels: false,
  detectors: false,
  paths: false,
};

describe('drawScene beams', () => {
  const G = buildJunctionGeometry(DEF.legs, DEF.hw as number);

  it('creates no beam gradients in light mode', () => {
    const { calls, canvas, restore } = stubDom();
    try {
      drawScene(canvas(), G, DEF, STATE, { ...OPTIONS, theme: 'light' });
      expect(calls.gradient).toBe(0);
      expect(calls.drawImage).toBe(0);
    } finally {
      restore();
    }
  });

  it('draws one beam per lamp in dark mode', () => {
    const { calls, canvas, restore } = stubDom();
    try {
      drawScene(canvas(), G, DEF, STATE, { ...OPTIONS, theme: 'dark' });
      // a car has two lamps and a CNG has one
      expect(calls.drawImage).toBe(3);
    } finally {
      restore();
    }
  });

  it('reuses the beam sprite on later frames instead of rebuilding it', () => {
    const { calls, canvas, restore } = stubDom();
    try {
      drawScene(canvas(), G, DEF, STATE, { ...OPTIONS, theme: 'dark' });
      const afterFirst = calls.gradient;
      drawScene(canvas(), G, DEF, STATE, { ...OPTIONS, theme: 'dark' });
      expect(calls.gradient).toBe(afterFirst);
      expect(calls.drawImage).toBe(6);
    } finally {
      restore();
    }
  });
});
