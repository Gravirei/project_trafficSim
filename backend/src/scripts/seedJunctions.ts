/**
 * Seeds junction definitions from real OpenStreetMap intersections in Rajshahi.
 *
 * Overpass is tried first with backoff because it returns exactly what is
 * needed, but the public endpoint is frequently at capacity; the OSM API is the
 * fallback and is asked for the box in tiles, because a whole city exceeds its
 * node limit. Whichever source answered is recorded so the provenance of the
 * geometry is never a mystery.
 *
 * The script also derives the street links between the chosen junctions, so
 * the console map can colour real roads rather than straight stubs.
 *
 * The script is idempotent: junctions are upserted by id, and rows an operator
 * has created are not deleted.
 *
 *   npm run db:seed-junctions --workspace=backend
 */
import pool from '../config/db';
import { logger } from '../config/logger';
import { buildRoadGraph, deriveLinks, roadName, type WalkJunction } from '../lib/osm/links';
import { fetchOsmApiTiled } from '../lib/osm/tiles';
import {
  ROAD_CLASSES,
  WALK_CLASSES,
  type Bbox,
  type OsmData,
  type OsmNode,
  type OsmWay,
} from '../lib/osm/types';
import { bearingDeg, angularGap } from '../lib/osm/links';
import { buildJunctionGeometry, compassName } from '../engine/sim/junctionGeometry';

/** Rajshahi city centre: Greater Road, Natore Road, Station Road, Upashahar,
 *  Shaheb Bazar and the Dhaka–Rajshahi Highway. */
const BBOX: Bbox = { south: 24.35, west: 88.57, north: 24.39, east: 88.64 };
const MAX_JUNCTIONS = 30;
const LEG_MERGE_DEGREES = 18;
const MIN_LEGS = 3;
const MAX_LEGS = 5;

const COMPASS_FULL: Record<string, string> = {
  N: 'NORTH',
  NE: 'NORTHEAST',
  E: 'EAST',
  SE: 'SOUTHEAST',
  S: 'SOUTH',
  SW: 'SOUTHWEST',
  W: 'WEST',
  NW: 'NORTHWEST',
};

interface Source extends OsmData {
  name: 'overpass' | 'osm-api';
}

// ---------------------------------------------------------------- fetching

async function fetchOverpass(): Promise<Source | null> {
  const classes = [...WALK_CLASSES].join('|');
  const query = `[out:json][timeout:60];
way["highway"~"^(${classes})$"](${BBOX.south},${BBOX.west},${BBOX.north},${BBOX.east});
out body geom;`;

  for (let attempt = 0; attempt < 3; attempt++) {
    const wait = 2000 * 2 ** attempt;
    try {
      const res = await fetch('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'User-Agent': 'greenwave-seed/1.0',
        },
        body: new URLSearchParams({ data: query }),
        signal: AbortSignal.timeout(70_000),
      });
      if (!res.ok) throw new Error(`status ${res.status}`);

      const json = (await res.json()) as {
        elements: Array<{
          type: string;
          id: number;
          lat?: number;
          lon?: number;
          nodes?: number[];
          tags?: Record<string, string>;
          geometry?: Array<{ lat: number; lon: number }>;
        }>;
      };

      const nodes = new Map<number, OsmNode>();
      const ways: OsmWay[] = [];
      for (const el of json.elements) {
        if (el.type === 'node' && el.lat !== undefined && el.lon !== undefined) {
          nodes.set(el.id, { id: el.id, lat: el.lat, lon: el.lon });
        } else if (el.type === 'way' && el.nodes) {
          ways.push({ id: el.id, nodes: el.nodes, tags: el.tags ?? {} });
        }
      }
      // Overpass `out geom` returns way geometry inline rather than as nodes,
      // so synthesise nodes from it when the node elements are absent.
      for (const el of json.elements) {
        if (el.type === 'way' && el.geometry && el.nodes) {
          el.geometry.forEach((g, i) => {
            const id = el.nodes![i];
            if (!nodes.has(id)) nodes.set(id, { id, lat: g.lat, lon: g.lon });
          });
        }
      }
      if (ways.length > 0) return { name: 'overpass', nodes, ways };
    } catch (err) {
      logger.warn({ err, attempt }, 'overpass unavailable, backing off');
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  return null;
}

async function fetchOsmApi(): Promise<Source> {
  const data = await fetchOsmApiTiled(BBOX, {
    onTile: (tile, index, total) =>
      logger.info({ index, total, west: tile.west, south: tile.south }, 'fetching OSM tile'),
  });
  return { name: 'osm-api', ...data };
}

// ------------------------------------------------------------- geometry

interface Candidate {
  node: OsmNode;
  legs: number[];
  lanes: number;
  name: string;
}

/**
 * Finds nodes where three or more major roads meet, and derives their legs.
 * Link roads are excluded here even though the graph walks them: a slip road
 * touching a junction would add a leg that carries no through traffic and
 * change the phase plan.
 */
function findIntersections(source: Source): Candidate[] {
  const { nodes, ways } = source;
  const byNode = new Map<number, OsmWay[]>();
  for (const way of ways) {
    if (!ROAD_CLASSES.has(way.tags.highway ?? '')) continue;
    for (const id of way.nodes) {
      if (!byNode.has(id)) byNode.set(id, []);
      byNode.get(id)!.push(way);
    }
  }

  const out: Candidate[] = [];
  for (const [nodeId, touching] of byNode) {
    const node = nodes.get(nodeId);
    if (!node || touching.length < MIN_LEGS) continue;

    const bearings: number[] = [];
    let lanes = 2;
    let name = '';

    for (const way of touching) {
      const i = way.nodes.indexOf(nodeId);
      // Bearing away from the junction along this way, in both directions.
      if (i > 0) {
        const prev = nodes.get(way.nodes[i - 1]);
        if (prev) bearings.push(bearingDeg(node, prev));
      }
      if (i < way.nodes.length - 1) {
        const next = nodes.get(way.nodes[i + 1]);
        if (next) bearings.push(bearingDeg(node, next));
      }
      const l = Number(way.tags.lanes ?? 0);
      if (l > lanes) lanes = l;
      if (!name) name = roadName(way.tags);
    }

    // Merge bearings that point down the same road.
    const legs: number[] = [];
    for (const b of bearings) {
      if (!legs.some((existing) => angularGap(existing, b) < LEG_MERGE_DEGREES)) {
        legs.push(b);
      }
    }
    if (legs.length < MIN_LEGS || legs.length > MAX_LEGS) continue;

    legs.sort((a, b) => a - b);
    out.push({ node, legs, lanes: Math.min(lanes, 4), name });
  }

  return out;
}

// --------------------------------------------------------------- phases

/**
 * Builds a conflict-free phase plan: legs roughly opposite each other are
 * served together, through and right in one phase and left in another. Only
 * one approach group ever moves at a time, so no two movements can conflict.
 */
function buildPhases(
  legs: number[],
  names: string[],
  hw: number
): { name: string; short: string; dur: 'thru' | 'left'; moves: [number, string][] }[] {
  const geometry = buildJunctionGeometry(legs, hw);
  const remaining = legs.map((_, i) => i);
  const groups: number[][] = [];

  while (remaining.length > 0) {
    const first = remaining.shift()!;
    const group = [first];

    // Pair with the most nearly opposite leg rather than requiring a fixed
    // window. A five-way junction rarely has an exact opposite, and refusing to
    // pair leaves single-leg phases that starve their approach.
    let best = -1;
    let bestGap = 0;
    for (const candidate of remaining) {
      const gap = angularGap(legs[candidate], legs[first]);
      if (gap > bestGap && gap >= 120) {
        bestGap = gap;
        best = candidate;
      }
    }
    if (best >= 0) group.push(remaining.splice(remaining.indexOf(best), 1)[0]);
    groups.push(group);
  }

  const phases: { name: string; short: string; dur: 'thru' | 'left'; moves: [number, string][] }[] =
    [];
  for (const group of groups) {
    const label = group.map((i) => names[i]).join(' · ');
    const movesOf = (kind: 'T' | 'L' | 'R'): [number, string][] =>
      group.flatMap((i) =>
        geometry.moves.some((m) => m.a === i && m.mv === kind)
          ? [[i, kind] as [number, string]]
          : []
      );
    // Left-hand traffic: the kerb-side turn runs with the through movement, and
    // the right turn — which crosses oncoming traffic — is protected.
    phases.push({
      name: `${label} THROUGH + LEFT`,
      short: `${label}·T+L`,
      dur: 'thru',
      moves: [...movesOf('T'), ...movesOf('L')],
    });
    const right = movesOf('R');
    if (right.length > 0) {
      phases.push({ name: `${label} RIGHT`, short: `${label}·R`, dur: 'left', moves: right });
    }
  }
  return phases;
}

function geometryFor(legCount: number, lanes: number): Record<string, number | boolean> {
  // Only the road half-width is stored: lanes, the junction box, the stop lines
  // and the clearances are all derived from it by junctionGeometry.ts.
  return { hw: lanes >= 4 ? 68 : lanes === 3 ? 51 : 34 };
}

// ----------------------------------------------------------------- write

async function main(): Promise<void> {
  const source = (await fetchOverpass()) ?? (await fetchOsmApi());
  logger.info({ source: source.name, ways: source.ways.length }, 'OSM data fetched');

  const candidates = findIntersections(source);
  logger.info({ candidates: candidates.length }, 'intersections found');

  // Prefer named intersections on bigger roads, then spread them out so the
  // map is not a clump.
  candidates.sort((a, b) => b.lanes - a.lanes || (b.name ? 1 : 0) - (a.name ? 1 : 0));
  const chosen: Candidate[] = [];
  for (const c of candidates) {
    if (chosen.length >= MAX_JUNCTIONS) break;
    const tooClose = chosen.some(
      (other) => Math.hypot(other.node.lat - c.node.lat, other.node.lon - c.node.lon) < 0.0012
    );
    if (!tooClose) chosen.push(c);
  }

  if (chosen.length < 15) {
    throw new Error(
      `Only ${chosen.length} intersections found in the Rajshahi box; refusing to replace the network`
    );
  }

  const subsystems = await pool.query<{ id: number; slug: string }>(
    'SELECT id, slug FROM subsystems ORDER BY id'
  );
  if (subsystems.rows.length === 0) {
    throw new Error('No subsystems exist; seed subsystems before junctions');
  }

  // The street graph has to be derived from the OSM data before it is thrown
  // away, and the leg angles it is matched against are the rounded ones the
  // database stores.
  const walkJunctions: WalkJunction[] = chosen.map((c) => ({
    nodeId: c.node.id,
    id: `osm${c.node.id}`,
    angles: c.legs.map((a) => Math.round(a)),
  }));
  const graph = buildRoadGraph(source.nodes, source.ways, WALK_CLASSES);
  const { links, stubs } = deriveLinks(graph, walkJunctions);
  logger.info({ links: links.length, stubs: stubs.length }, 'street links derived');

  const client = await pool.connect();
  let written = 0;
  try {
    await client.query('BEGIN');

    // The five synthetic junctions that shipped before the map existed are
    // superseded by real intersections. Removed by id so the end state is the
    // same on every run; rows an operator has since created are untouched.
    await client.query('DELETE FROM junction_def WHERE id = ANY($1::text[])', [
      ['cross', 'round', 'y', 't', 'penta'],
    ]);

    // The previous city's junctions go with them, and the cascades take their
    // devices, detectors, alerts, metrics and logs with them. Only `osm…` ids
    // are removed, so an operator-created junction survives.
    await client.query(
      "DELETE FROM junction_def WHERE id LIKE 'osm%' AND NOT (id = ANY($1::text[]))",
      [walkJunctions.map((j) => j.id)]
    );

    for (const [index, c] of chosen.entries()) {
      const id = `osm${c.node.id}`;
      const code = `T${String(index + 1).padStart(2, '0')}`;
      const shape = c.legs.length === 3 ? 't' : c.legs.length === 4 ? 'cross' : 'penta';
      // Two legs can round to the same compass point on an irregular junction;
      // an operator cannot tell two phases called "E THROUGH" apart, so the
      // later one is suffixed.
      const legNames = c.legs.map(compassName);
      const seen = new Map<string, number>();
      const uniqueNames = legNames.map((name) => {
        const count = seen.get(name) ?? 0;
        seen.set(name, count + 1);
        return count === 0 ? name : `${name}${count + 1}`;
      });
      const phases = buildPhases(
        c.legs,
        uniqueNames,
        geometryFor(c.legs.length, c.lanes).hw as number
      );

      await client.query(
        `INSERT INTO junction_def
           (id, code, name, shape, legs, leg_angles, leg_names, leg_full, map_pos, geometry, phases, move_w)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb,$12::jsonb)
         ON CONFLICT (id) DO UPDATE SET
           code = EXCLUDED.code, name = EXCLUDED.name, shape = EXCLUDED.shape,
           legs = EXCLUDED.legs, leg_angles = EXCLUDED.leg_angles,
           leg_names = EXCLUDED.leg_names, leg_full = EXCLUDED.leg_full,
           map_pos = EXCLUDED.map_pos, geometry = EXCLUDED.geometry,
           phases = EXCLUDED.phases, move_w = EXCLUDED.move_w`,
        [
          id,
          code,
          c.name || `RAJSHAHI ${code}`,
          shape,
          c.legs.length,
          c.legs.map((a) => Math.round(a)),
          uniqueNames,
          uniqueNames.map((n) => COMPASS_FULL[n] ?? n),
          JSON.stringify({ lat: c.node.lat, lng: c.node.lon }),
          JSON.stringify(geometryFor(c.legs.length, c.lanes)),
          JSON.stringify(phases),
          JSON.stringify({ L: 0.2, T: 0.6, R: 0.2, '*': 0 }),
        ]
      );

      await client.query(
        `INSERT INTO phase_durations (junction_id, thru, left_phase, yellow, allred, truck_share)
         VALUES ($1, 14, 7, 3, 2, 0.12)
         ON CONFLICT (junction_id) DO NOTHING`,
        [id]
      );

      // Spread junctions across subsystems so an assignment actually scopes
      // something; otherwise every junction lands in the first subsystem and a
      // maintainer's assignment means nothing.
      const subsystemId = subsystems.rows[index % subsystems.rows.length].id;
      // DO NOTHING, not DO UPDATE: an administrator can move a junction between
      // subsystems, and re-running the seed must not silently revert that.
      await client.query(
        `INSERT INTO junction_subsystem (junction_id, subsystem_id) VALUES ($1, $2)
         ON CONFLICT (junction_id) DO NOTHING`,
        [id, subsystemId]
      );
      written++;
    }

    // Links are replaced wholesale for the seeded junctions: the street graph
    // is derived from OSM on every run, so a stale row would be a road that no
    // longer connects anything.
    await client.query("DELETE FROM junction_link WHERE a_id LIKE 'osm%'");
    for (const link of [...links, ...stubs.map((s) => ({ ...s, b: null, bLeg: null }))]) {
      await client.query(
        `INSERT INTO junction_link (a_id, a_leg, b_id, b_leg, road, length_m, coords)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
        [
          link.a,
          link.aLeg,
          'b' in link ? link.b : null,
          'bLeg' in link ? link.bLeg : null,
          link.road,
          link.lengthM,
          JSON.stringify(link.coords),
        ]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  logger.info(
    { written, links: links.length, stubs: stubs.length, source: source.name },
    'junction seed complete'
  );
  await pool.end();
}

void main().catch((err) => {
  logger.error({ err }, 'junction seed failed');
  process.exit(1);
});
