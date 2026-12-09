/**
 * Shared network-map model: the junction join, the queue colour scale and the
 * street features the map draws.
 *
 * Pure functions, so the colouring rules can be tested without a browser.
 */

import type { ApiAlert, ApiDevice, ApiJunction, ApiJunctionLink } from '@/lib/api/types';

export interface NetworkJunctionStatus {
  id: string;
  mode: string;
  phase: number;
  interval: string;
  t: number;
  plan: number;
  resting: boolean;
  queues: number[];
  served: number;
  waitAvg: number;
}

export interface NetworkStatus {
  junctions: NetworkJunctionStatus[];
  viewers: Record<string, number>;
}

/** A junction definition joined with its live status, cabinet and alerts. */
export interface LiveJunction {
  id: string;
  code: string;
  name: string;
  shape: string;
  legs: number;
  legAngles: number[];
  legNames: string[];
  lat: number;
  lng: number;
  phases: ApiJunction['phases'];
  mode: string;
  phase: number;
  interval: string;
  t: number;
  plan: number;
  resting: boolean;
  queues: number[];
  served: number;
  waitAvg: number;
  device: ApiDevice | null;
  alerts: ApiAlert[];
  /** False when the cabinet is offline or the socket has no status for it. */
  live: boolean;
}

/** Queue thresholds, unchanged from the map this replaced. */
export const QUEUE_COLOURS = {
  free: '#3fcfb6',
  busy: '#f2c14b',
  jam: '#e2588f',
  off: '#8a93c9',
} as const;

export type QueueLevel = 'free' | 'busy' | 'jam';

export function levelOf(queue: number): QueueLevel {
  return queue > 12 ? 'jam' : queue > 6 ? 'busy' : 'free';
}

export function queueColour(queue: number): string {
  return QUEUE_COLOURS[levelOf(queue)];
}

/** No live data: the cabinet is offline, or the socket has not reported it. */
export function isOffline(junction: LiveJunction): boolean {
  return !junction.live || junction.device?.comms_state === 'offline';
}

export function totalQueue(junction: LiveJunction): number {
  return junction.queues.reduce((a, b) => a + b, 0);
}

export function joinJunctions(
  definitions: ApiJunction[],
  status: NetworkStatus | null,
  devices: ApiDevice[],
  alerts: ApiAlert[]
): LiveJunction[] {
  const statusById = new Map((status?.junctions ?? []).map((s) => [s.id, s]));
  const deviceById = new Map(devices.map((d) => [d.junction_id, d]));
  const alertsById = new Map<string, ApiAlert[]>();
  for (const alert of alerts) {
    if (!alertsById.has(alert.junction_id)) alertsById.set(alert.junction_id, []);
    alertsById.get(alert.junction_id)!.push(alert);
  }

  return definitions.map((def) => {
    const s = statusById.get(def.id);
    return {
      id: def.id,
      code: def.code,
      name: def.name,
      shape: def.shape,
      legs: def.legs,
      legAngles: def.leg_angles,
      legNames: def.leg_names,
      lat: def.map_pos.lat,
      lng: def.map_pos.lng,
      phases: def.phases,
      mode: s?.mode ?? 'fixed',
      phase: s?.phase ?? 0,
      interval: s?.interval ?? 'G',
      t: s?.t ?? 0,
      plan: s?.plan ?? 0,
      resting: s?.resting ?? false,
      queues: s?.queues ?? def.leg_angles.map(() => 0),
      served: s?.served ?? 0,
      waitAvg: s?.waitAvg ?? 0,
      device: deviceById.get(def.id) ?? null,
      alerts: alertsById.get(def.id) ?? [],
      live: s !== undefined,
    };
  });
}

/* ------------------------------------------------------------------ */
/* Street geometry                                                     */
/* ------------------------------------------------------------------ */

const METRES_PER_DEGREE = 111_320;

function segmentLengthM(a: [number, number], b: [number, number]): number {
  const dy = (a[1] - b[1]) * METRES_PER_DEGREE;
  const dx = (a[0] - b[0]) * METRES_PER_DEGREE * Math.cos((a[1] * Math.PI) / 180);
  return Math.hypot(dx, dy);
}

/**
 * Splits a polyline at its midpoint by length, so each half can be coloured by
 * the queue on the approach it feeds.
 */
export function splitAtMidpoint(
  coords: [number, number][]
): [[number, number][], [number, number][]] {
  if (coords.length < 2) return [coords, coords];
  const lengths = coords.slice(1).map((p, i) => segmentLengthM(coords[i], p));
  const total = lengths.reduce((a, b) => a + b, 0);
  const half = total / 2;

  let travelled = 0;
  for (let i = 0; i < lengths.length; i++) {
    if (travelled + lengths[i] >= half) {
      const f = lengths[i] === 0 ? 0 : (half - travelled) / lengths[i];
      const a = coords[i];
      const b = coords[i + 1];
      const mid: [number, number] = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      return [
        [...coords.slice(0, i + 1), mid],
        [mid, ...coords.slice(i + 1)],
      ];
    }
    travelled += lengths[i];
  }
  return [coords, coords];
}

export interface RoadFeature {
  type: 'Feature';
  properties: { c: string; q: number; code: string; off: number };
  geometry: { type: 'LineString'; coordinates: [number, number][] };
}

/**
 * One feature per half-link and per stub. The half leaving junction A carries
 * A's queue on the leg that half sits on; the half arriving at B carries B's.
 */
export function roadFeatures(
  links: ApiJunctionLink[],
  byId: Map<string, LiveJunction>
): { type: 'FeatureCollection'; features: RoadFeature[] } {
  const features: RoadFeature[] = [];

  const add = (junction: LiveJunction, leg: number, coordinates: [number, number][]) => {
    const off = isOffline(junction);
    const q = junction.queues[leg] ?? 0;
    features.push({
      type: 'Feature',
      properties: {
        c: off ? QUEUE_COLOURS.off : queueColour(q),
        q,
        code: junction.code,
        off: off ? 1 : 0,
      },
      geometry: { type: 'LineString', coordinates },
    });
  };

  for (const link of links) {
    const a = byId.get(link.a_id);
    if (!a) continue;
    const b = link.b_id ? byId.get(link.b_id) : null;
    if (!b) {
      add(a, link.a_leg, link.coords);
      continue;
    }
    const [first, second] = splitAtMidpoint(link.coords);
    add(a, link.a_leg, first);
    add(b, link.b_leg ?? 0, second);
  }

  return { type: 'FeatureCollection', features };
}

/** Bounding box of every junction, as MapLibre expects it. */
export function junctionBounds(junctions: LiveJunction[]): [[number, number], [number, number]] {
  const xs = junctions.map((j) => j.lng);
  const ys = junctions.map((j) => j.lat);
  return [
    [Math.min(...xs), Math.min(...ys)],
    [Math.max(...xs), Math.max(...ys)],
  ];
}

/** "4m" / "3h" — how long ago an ISO timestamp was. */
export function ago(iso: string, now = Date.now()): string {
  const minutes = Math.max(1, Math.round((now - new Date(iso).getTime()) / 60_000));
  return minutes < 60 ? `${minutes}m` : `${Math.round(minutes / 60)}h`;
}
