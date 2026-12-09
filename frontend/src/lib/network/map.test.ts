import { describe, expect, it } from 'vitest';
import {
  junctionBounds,
  levelOf,
  queueColour,
  QUEUE_COLOURS,
  roadFeatures,
  splitAtMidpoint,
  type LiveJunction,
} from './map';
import type { ApiJunctionLink } from '@/lib/api/types';

function junction(overrides: Partial<LiveJunction> = {}): LiveJunction {
  return {
    id: 'osm1',
    code: 'T01',
    name: 'Greater Road',
    shape: 'cross',
    legs: 4,
    legAngles: [0, 90, 180, 270],
    legNames: ['N', 'E', 'S', 'W'],
    lat: 24.37,
    lng: 88.6,
    phases: [],
    mode: 'actuated',
    phase: 0,
    interval: 'G',
    t: 3,
    plan: 20,
    resting: false,
    queues: [0, 0, 0, 0],
    served: 0,
    waitAvg: 0,
    device: null,
    alerts: [],
    live: true,
    ...overrides,
  };
}

const link = (overrides: Partial<ApiJunctionLink> = {}): ApiJunctionLink => ({
  id: 1,
  a_id: 'osm1',
  a_leg: 0,
  b_id: 'osm2',
  b_leg: 2,
  road: 'Greater Road',
  length_m: 300,
  coords: [
    [88.6, 24.37],
    [88.6, 24.3727],
  ],
  ...overrides,
});

describe('queue colour scale', () => {
  it('uses the existing thresholds', () => {
    expect(levelOf(0)).toBe('free');
    expect(levelOf(6)).toBe('free');
    expect(levelOf(7)).toBe('busy');
    expect(levelOf(12)).toBe('busy');
    expect(levelOf(13)).toBe('jam');
  });

  it('maps each level to its colour', () => {
    expect(queueColour(3)).toBe(QUEUE_COLOURS.free);
    expect(queueColour(9)).toBe(QUEUE_COLOURS.busy);
    expect(queueColour(20)).toBe(QUEUE_COLOURS.jam);
  });
});

describe('splitAtMidpoint', () => {
  it('splits a two-point line into two halves that meet at the midpoint', () => {
    const [first, second] = splitAtMidpoint([
      [88.6, 24.37],
      [88.6, 24.3727],
    ]);
    expect(first).toHaveLength(2);
    expect(second).toHaveLength(2);
    expect(first[0]).toEqual([88.6, 24.37]);
    expect(second[1]).toEqual([88.6, 24.3727]);
    // the two halves share the midpoint
    expect(first[1]).toEqual(second[0]);
    // and it sits halfway along the line
    expect(first[1][1]).toBeCloseTo(24.37135, 5);
  });

  it('splits by length, not by vertex count', () => {
    // one short segment then one long one: the split lands inside the long one
    const [first, second] = splitAtMidpoint([
      [88.6, 24.37],
      [88.6, 24.3701],
      [88.6, 24.38],
    ]);
    expect(first[0]).toEqual([88.6, 24.37]);
    expect(second[second.length - 1]).toEqual([88.6, 24.38]);
    expect(first[first.length - 1]).toEqual(second[0]);
  });

  it('returns a degenerate split for a single point', () => {
    const [first, second] = splitAtMidpoint([[88.6, 24.37]]);
    expect(first).toEqual([[88.6, 24.37]]);
    expect(second).toEqual([[88.6, 24.37]]);
  });
});

describe('roadFeatures', () => {
  const byId = new Map<string, LiveJunction>([
    ['osm1', junction({ id: 'osm1', code: 'T01', queues: [2, 0, 0, 0] })],
    ['osm2', junction({ id: 'osm2', code: 'T02', queues: [0, 0, 18, 0] })],
  ]);

  it('colours the half leaving A by A and the half arriving at B by B', () => {
    const { features } = roadFeatures([link()], byId);
    expect(features).toHaveLength(2);

    // A's leg 0 holds 2 cars -> free
    expect(features[0].properties).toMatchObject({ code: 'T01', q: 2, c: QUEUE_COLOURS.free });
    // B's leg 2 holds 18 cars -> congested
    expect(features[1].properties).toMatchObject({ code: 'T02', q: 18, c: QUEUE_COLOURS.jam });
  });

  it('gives the first half to A and the second half to B', () => {
    const { features } = roadFeatures([link()], byId);
    expect(features[0].geometry.coordinates[0]).toEqual([88.6, 24.37]);
    expect(features[1].geometry.coordinates[1]).toEqual([88.6, 24.3727]);
  });

  it('colours a stub from its own junction and leg', () => {
    const { features } = roadFeatures([link({ b_id: null, b_leg: null, a_leg: 1 })], byId);
    expect(features).toHaveLength(1);
    expect(features[0].properties.code).toBe('T01');
    expect(features[0].geometry.coordinates).toHaveLength(2);
  });

  it('marks an offline junction as no-data instead of a queue colour', () => {
    const offline = new Map(byId);
    offline.set('osm1', junction({ id: 'osm1', code: 'T01', queues: [30, 0, 0, 0], live: false }));
    const { features } = roadFeatures([link()], offline);
    expect(features[0].properties).toMatchObject({ c: QUEUE_COLOURS.off, off: 1 });
  });

  it('marks a junction whose cabinet is offline as no-data', () => {
    const offline = new Map(byId);
    offline.set(
      'osm2',
      junction({
        id: 'osm2',
        code: 'T02',
        queues: [0, 0, 18, 0],
        device: {
          junction_id: 'osm2',
          cabinet_id: 'CAB-T02',
          firmware: 'v4.2.1',
          comms_state: 'offline',
          power_state: 'mains',
          last_heartbeat: '',
          detector_faults: 0,
          detector_total: 4,
        },
      })
    );
    const { features } = roadFeatures([link()], offline);
    expect(features[1].properties).toMatchObject({ c: QUEUE_COLOURS.off, off: 1 });
  });

  it('skips a link whose junction is unknown', () => {
    const { features } = roadFeatures([link({ a_id: 'missing' })], byId);
    expect(features).toHaveLength(0);
  });
});

describe('junctionBounds', () => {
  it('returns the box MapLibre expects', () => {
    const bounds = junctionBounds([
      junction({ lng: 88.58, lat: 24.36 }),
      junction({ lng: 88.63, lat: 24.39 }),
    ]);
    expect(bounds).toEqual([
      [88.58, 24.36],
      [88.63, 24.39],
    ]);
  });
});
