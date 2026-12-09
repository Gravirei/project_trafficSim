/**
 * Derives the road links between junctions from raw OpenStreetMap data.
 *
 * The console map colours real streets between junctions, not straight stubs
 * drawn at each junction's leg angles, so the seed has to work out which
 * streets actually connect which junctions before the OSM data is discarded.
 *
 * Pure functions over plain data: no database, no network, no clock.
 */

export interface WalkNode {
  lat: number;
  lon: number;
}

export interface WalkWay {
  nodes: number[];
  tags: Record<string, string>;
}

/** A chosen junction, keyed by the OSM node it sits on. */
export interface WalkJunction {
  nodeId: number;
  /** `junction_def.id`. */
  id: string;
  /** `leg_angles` from `junction_def`. */
  angles: number[];
}

export interface RoadGraph {
  nodes: Map<number, WalkNode>;
  /** Undirected adjacency over the major-road ways. */
  adj: Map<number, Set<number>>;
  /** Undirected edge name, keyed `"lo:hi"`. */
  name: Map<string, string>;
}

export interface DerivedLink {
  /** `junction_def.id` at each end. */
  a: string;
  b: string;
  aLeg: number;
  bLeg: number;
  road: string;
  lengthM: number;
  /** `[lng, lat]` pairs, junction A first. */
  coords: [number, number][];
}

export interface DerivedStub {
  /** `junction_def.id`. */
  a: string;
  aLeg: number;
  road: string;
  lengthM: number;
  coords: [number, number][];
}

/** Walk at most this far looking for another junction. */
export const WALK_MAX_LENGTH_M = 900;
/** A walk that reaches no junction is cut to this. */
export const STUB_LENGTH_M = 170;
/** A turn sharper than this ends the walk. */
export const MAX_TURN_DEGREES = 55;
/** Stubs shorter than this are noise. */
export const MIN_STUB_LENGTH_M = 30;

const METRES_PER_DEGREE = 111_320;

export function distanceM(a: WalkNode, b: WalkNode): number {
  const dy = (a.lat - b.lat) * METRES_PER_DEGREE;
  const dx = (a.lon - b.lon) * METRES_PER_DEGREE * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dx, dy);
}

/** Compass bearing from `from` to `to`, 0 = north, 90 = east. */
export function bearingDeg(from: WalkNode, to: WalkNode): number {
  const dLon = ((to.lon - from.lon) * Math.PI) / 180;
  const lat1 = (from.lat * Math.PI) / 180;
  const lat2 = (to.lat * Math.PI) / 180;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export function angularGap(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** The leg whose angle is closest to `bearing`. */
export function legForAngles(angles: number[], bearing: number): number {
  let best = 0;
  let bestGap = Infinity;
  for (let i = 0; i < angles.length; i++) {
    const gap = angularGap(angles[i], bearing);
    if (gap < bestGap) {
      bestGap = gap;
      best = i;
    }
  }
  return best;
}

/** English name when the way has one, otherwise the local name. */
export function roadName(tags: Record<string, string>): string {
  return tags['name:en'] ?? tags.name ?? '';
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

export function buildRoadGraph(
  nodes: Map<number, WalkNode>,
  ways: WalkWay[],
  classes: ReadonlySet<string>
): RoadGraph {
  const adj = new Map<number, Set<number>>();
  const name = new Map<string, string>();

  for (const way of ways) {
    if (!classes.has(way.tags.highway ?? '')) continue;
    const label = roadName(way.tags);
    for (let i = 0; i < way.nodes.length - 1; i++) {
      const a = way.nodes[i];
      const b = way.nodes[i + 1];
      if (!nodes.has(a) || !nodes.has(b)) continue;
      if (!adj.has(a)) adj.set(a, new Set());
      if (!adj.has(b)) adj.set(b, new Set());
      adj.get(a)!.add(b);
      adj.get(b)!.add(a);
      // First way to claim an edge names it; a link road should not overwrite
      // the main road it hangs off.
      if (label && !name.has(edgeKey(a, b))) name.set(edgeKey(a, b), label);
    }
  }

  return { nodes, adj, name };
}

/**
 * Walks out from every junction along the road graph and records where it
 * arrives. A walk that reaches another junction is a link; one that runs out of
 * road, turns too sharply or exceeds the length limit becomes a short stub.
 */
export function deriveLinks(
  graph: RoadGraph,
  junctions: WalkJunction[]
): { links: DerivedLink[]; stubs: DerivedStub[] } {
  const byNode = new Map(junctions.map((j) => [j.nodeId, j]));
  const links: DerivedLink[] = [];
  const stubs: DerivedStub[] = [];
  const seen = new Set<string>();
  const at = (id: number) => graph.nodes.get(id)!;
  const toLngLat = (n: WalkNode): [number, number] => [
    Math.round(n.lon * 1e6) / 1e6,
    Math.round(n.lat * 1e6) / 1e6,
  ];

  for (const junction of junctions) {
    const firsts = graph.adj.get(junction.nodeId);
    if (!firsts) continue;

    for (const first of firsts) {
      const path = [junction.nodeId, first];
      let length = distanceM(at(junction.nodeId), at(first));
      let end: number | null = null;

      for (;;) {
        const cur = path[path.length - 1];
        if (cur !== junction.nodeId && byNode.has(cur)) {
          end = cur;
          break;
        }
        if (length > WALK_MAX_LENGTH_M) break;

        const prev = path[path.length - 2];
        const heading = bearingDeg(at(prev), at(cur));
        const candidates = [...(graph.adj.get(cur) ?? [])].filter(
          (n) => n !== prev && !path.includes(n)
        );
        if (candidates.length === 0) break;

        const next = candidates.reduce((best, n) =>
          angularGap(bearingDeg(at(cur), at(n)), heading) <
          angularGap(bearingDeg(at(cur), at(best)), heading)
            ? n
            : best
        );
        if (angularGap(bearingDeg(at(cur), at(next)), heading) > MAX_TURN_DEGREES) break;

        length += distanceM(at(cur), at(next));
        path.push(next);
      }

      const pts = path.map(at);
      const aLeg = legForAngles(
        junction.angles,
        bearingDeg(pts[0], pts[Math.min(2, pts.length - 1)])
      );
      const road = graph.name.get(edgeKey(path[0], path[1])) ?? '';

      if (end !== null) {
        const other = byNode.get(end)!;
        // Both carriageways of a dual road are kept, but the same walk found
        // from each end is not stored twice.
        const signature = path
          .slice(1, -1)
          .sort((x, y) => x - y)
          .slice(0, 6)
          .join(',');
        const dedupe = `${edgeKey(junction.nodeId, end)}:${signature}`;
        if (seen.has(dedupe)) continue;
        seen.add(dedupe);

        const bLeg = legForAngles(
          other.angles,
          bearingDeg(pts[pts.length - 1], pts[pts.length > 2 ? pts.length - 3 : pts.length - 2])
        );
        links.push({
          a: junction.id,
          b: other.id,
          aLeg,
          bLeg,
          road,
          lengthM: Math.round(length),
          coords: pts.map(toLngLat),
        });
        continue;
      }

      const cut = [pts[0]];
      let cutLength = 0;
      for (const p of pts.slice(1)) {
        cutLength += distanceM(cut[cut.length - 1], p);
        cut.push(p);
        if (cutLength > STUB_LENGTH_M) break;
      }
      if (cutLength > MIN_STUB_LENGTH_M) {
        stubs.push({
          a: junction.id,
          aLeg,
          road,
          lengthM: Math.round(cutLength),
          coords: cut.map(toLngLat),
        });
      }
    }
  }

  return { links, stubs };
}
