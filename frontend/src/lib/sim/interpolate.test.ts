import { describe, expect, it } from 'vitest';
import {
  advanceClock,
  createBuffer,
  createClock,
  interpolate,
  lerpAngle,
  MAX_EXTRAPOLATION_S,
  pushSnapshot,
  renderTarget,
  type InterpSnapshot,
  type InterpVehicle,
} from './interpolate';

function vehicle(overrides: Partial<InterpVehicle> = {}): InterpVehicle {
  return {
    id: 1,
    x: 100,
    y: 200,
    ang: 0,
    v: 10,
    len: 30,
    w: 14,
    type: 'car',
    color: '#fff',
    brk: 0,
    legA: 0,
    laneId: 0,
    s: 0,
    ...overrides,
  };
}

function snapshot(
  simT: number,
  receivedAt: number,
  overrides: Partial<InterpSnapshot> = {}
): InterpSnapshot {
  return {
    id: 'osm1',
    simT,
    receivedAt,
    vehicles: [vehicle()],
    peds: [{ leg: 0, dir: 1, t: 0, off: 0 }],
    ...overrides,
  };
}

describe('lerpAngle', () => {
  it('interpolates along the shortest arc across the ±π wrap', () => {
    // from just below +π to just above -π is a small step, not a full turn
    const a = Math.PI - 0.1;
    const b = -Math.PI + 0.1;
    const mid = lerpAngle(a, b, 0.5);
    expect(Math.abs(mid)).toBeGreaterThan(Math.PI - 0.05);
    expect(Math.abs(Math.abs(mid) - Math.PI)).toBeLessThan(0.05);
  });

  it('interpolates plainly when there is no wrap', () => {
    expect(lerpAngle(0, 1, 0.5)).toBeCloseTo(0.5, 6);
  });
});

describe('interpolate', () => {
  it('puts a vehicle halfway between two snapshots', () => {
    const buffer = createBuffer();
    pushSnapshot(buffer, snapshot(0, 0, { vehicles: [vehicle({ x: 100, y: 200, v: 10 })] }));
    pushSnapshot(buffer, snapshot(1, 100, { vehicles: [vehicle({ x: 200, y: 400, v: 20 })] }));

    const frame = interpolate(buffer, 0.5)!;
    expect(frame.vehicles[0].x).toBeCloseTo(150, 6);
    expect(frame.vehicles[0].y).toBeCloseTo(300, 6);
    expect(frame.vehicles[0].v).toBeCloseTo(15, 6);
  });

  it('interpolates the heading along the shortest arc', () => {
    const buffer = createBuffer();
    pushSnapshot(buffer, snapshot(0, 0, { vehicles: [vehicle({ ang: Math.PI - 0.1 })] }));
    pushSnapshot(buffer, snapshot(1, 100, { vehicles: [vehicle({ ang: -Math.PI + 0.1 })] }));

    const frame = interpolate(buffer, 0.5)!;
    expect(Math.abs(Math.abs(frame.vehicles[0].ang) - Math.PI)).toBeLessThan(0.05);
  });

  it('does not draw a vehicle that is only in the newer snapshot', () => {
    const buffer = createBuffer();
    pushSnapshot(buffer, snapshot(0, 0, { vehicles: [vehicle({ id: 1 })] }));
    pushSnapshot(buffer, snapshot(1, 100, { vehicles: [vehicle({ id: 1 }), vehicle({ id: 2 })] }));

    const frame = interpolate(buffer, 0.5)!;
    expect(frame.vehicles.map((v) => v.id)).toEqual([1]);
  });

  it('shows that vehicle once the clock reaches the newer snapshot', () => {
    const buffer = createBuffer();
    pushSnapshot(buffer, snapshot(0, 0, { vehicles: [vehicle({ id: 1 })] }));
    pushSnapshot(buffer, snapshot(1, 100, { vehicles: [vehicle({ id: 1 }), vehicle({ id: 2 })] }));

    const frame = interpolate(buffer, 1)!;
    expect(frame.vehicles.map((v) => v.id).sort()).toEqual([1, 2]);
  });

  it('holds a vehicle that left the scene until the newer snapshot is reached', () => {
    const buffer = createBuffer();
    pushSnapshot(buffer, snapshot(0, 0, { vehicles: [vehicle({ id: 1 }), vehicle({ id: 2 })] }));
    pushSnapshot(buffer, snapshot(1, 100, { vehicles: [vehicle({ id: 1 })] }));

    const frame = interpolate(buffer, 0.5)!;
    expect(frame.vehicles.map((v) => v.id)).toEqual([1, 2]);

    const later = interpolate(buffer, 1)!;
    expect(later.vehicles.map((v) => v.id)).toEqual([1]);
  });

  it('extrapolates a late frame along the heading, capped at 100 ms', () => {
    const buffer = createBuffer();
    pushSnapshot(buffer, snapshot(0, 0, { vehicles: [vehicle({ x: 0, y: 0, ang: 0, v: 100 })] }));

    const short = interpolate(buffer, 0.05)!;
    expect(short.vehicles[0].x).toBeCloseTo(5, 6);
    expect(short.vehicles[0].y).toBeCloseTo(0, 6);

    const long = interpolate(buffer, 5)!;
    expect(long.vehicles[0].x).toBeCloseTo(100 * MAX_EXTRAPOLATION_S, 6);
  });

  it('interpolates pedestrian progress', () => {
    const buffer = createBuffer();
    pushSnapshot(buffer, snapshot(0, 0, { peds: [{ leg: 0, dir: 1, t: 0, off: 0 }] }));
    pushSnapshot(buffer, snapshot(1, 100, { peds: [{ leg: 0, dir: 1, t: 1, off: 0 }] }));

    const frame = interpolate(buffer, 0.25)!;
    expect(frame.peds[0].t).toBeCloseTo(0.25, 6);
  });

  it('takes the discrete fields from the nearer snapshot', () => {
    const buffer = createBuffer();
    pushSnapshot(buffer, snapshot(0, 0));
    pushSnapshot(buffer, snapshot(1, 100));

    expect(interpolate(buffer, 0.2)!.base.simT).toBe(0);
    expect(interpolate(buffer, 0.8)!.base.simT).toBe(1);
  });
});

describe('buffer', () => {
  it('keeps only the last six snapshots', () => {
    const buffer = createBuffer();
    for (let i = 0; i < 10; i++) pushSnapshot(buffer, snapshot(i, i * 100));
    expect(buffer.snapshots).toHaveLength(6);
    expect(buffer.snapshots[5].simT).toBe(9);
  });

  it('clears the buffer after a gap of more than a second', () => {
    const buffer = createBuffer();
    pushSnapshot(buffer, snapshot(0, 0));
    pushSnapshot(buffer, snapshot(1, 100));
    pushSnapshot(buffer, snapshot(2, 5000));

    expect(buffer.snapshots).toHaveLength(1);
    expect(buffer.reset).toBe(true);
  });

  it('clears the buffer when the junction changes', () => {
    const buffer = createBuffer();
    pushSnapshot(buffer, snapshot(0, 0));
    pushSnapshot(buffer, snapshot(1, 100, { id: 'osm2' }));

    expect(buffer.snapshots).toHaveLength(1);
    expect(buffer.reset).toBe(true);
  });
});

describe('render clock', () => {
  it('starts just behind the newest snapshot', () => {
    const buffer = createBuffer();
    pushSnapshot(buffer, snapshot(10, 0));
    pushSnapshot(buffer, snapshot(10.1, 100));

    expect(renderTarget(buffer)).toBeCloseTo(10.1 - 0.15, 3);

    const clock = createClock();
    expect(advanceClock(clock, buffer, 100)).toBeCloseTo(10.1 - 0.15, 3);
  });

  it('advances smoothly and never runs backwards', () => {
    const buffer = createBuffer();
    for (let i = 0; i < 6; i++) pushSnapshot(buffer, snapshot(i * 0.1, i * 100));
    const clock = createClock();
    let previous = advanceClock(clock, buffer, 500);

    let now = 500;
    for (let i = 0; i < 120; i++) {
      now += 16.7;
      const value = advanceClock(clock, buffer, now);
      expect(value).toBeGreaterThanOrEqual(previous);
      previous = value;
    }
  });

  it('snaps after a reset instead of sliding', () => {
    const buffer = createBuffer();
    for (let i = 0; i < 4; i++) pushSnapshot(buffer, snapshot(i * 0.1, i * 100));
    const clock = createClock();
    advanceClock(clock, buffer, 300);

    pushSnapshot(buffer, snapshot(50, 5000));
    const snapped = advanceClock(clock, buffer, 5000);
    expect(snapped).toBeCloseTo(renderTarget(buffer), 3);
    expect(snapped).toBeGreaterThan(49);
  });

  it('does not advance while the simulation is paused', () => {
    const buffer = createBuffer();
    pushSnapshot(buffer, snapshot(10, 0));
    pushSnapshot(buffer, snapshot(10, 100));
    const clock = createClock();
    const first = advanceClock(clock, buffer, 100);
    const second = advanceClock(clock, buffer, 600);
    expect(second).toBeCloseTo(first, 3);
  });
});
