/**
 * Fetches a bounding box from the OSM API in tiles.
 *
 * The API refuses a whole city in one request — Rajshahi returns "You
 * requested too many nodes (limit is 50000)" — so the box is cut into a grid
 * and fetched one tile at a time. Nodes and ways are merged by id, so a way
 * that crosses a tile boundary is not duplicated.
 */

import { parseOsmXml } from './parse';
import type { Bbox, OsmData, OsmNode, OsmWay } from './types';

export const DEFAULT_TILE_COLUMNS = 4;
export const DEFAULT_TILE_ROWS = 4;
const DEFAULT_DELAY_MS = 400;
const DEFAULT_USER_AGENT = 'greenwave-seed/1.0 (junction seeding)';

/** Cuts `bbox` into `columns × rows` tiles, west to east, south to north. */
export function splitBbox(
  bbox: Bbox,
  columns = DEFAULT_TILE_COLUMNS,
  rows = DEFAULT_TILE_ROWS
): Bbox[] {
  const dLon = (bbox.east - bbox.west) / columns;
  const dLat = (bbox.north - bbox.south) / rows;
  const tiles: Bbox[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      tiles.push({
        south: bbox.south + dLat * row,
        north: row === rows - 1 ? bbox.north : bbox.south + dLat * (row + 1),
        west: bbox.west + dLon * col,
        east: col === columns - 1 ? bbox.east : bbox.west + dLon * (col + 1),
      });
    }
  }
  return tiles;
}

export interface TiledFetchOptions {
  fetchImpl?: typeof fetch;
  delayMs?: number;
  userAgent?: string;
  columns?: number;
  rows?: number;
  /** Called once per tile so the seed can report progress. */
  onTile?: (tile: Bbox, index: number, total: number) => void;
}

export async function fetchOsmApiTiled(
  bbox: Bbox,
  options: TiledFetchOptions = {}
): Promise<OsmData> {
  const doFetch = options.fetchImpl ?? fetch;
  const delayMs = options.delayMs ?? DEFAULT_DELAY_MS;
  const tiles = splitBbox(bbox, options.columns, options.rows);

  const nodes = new Map<number, OsmNode>();
  const ways = new Map<number, OsmWay>();

  for (const [index, tile] of tiles.entries()) {
    options.onTile?.(tile, index + 1, tiles.length);
    const url = `https://api.openstreetmap.org/api/0.6/map?bbox=${tile.west},${tile.south},${tile.east},${tile.north}`;
    const res = await doFetch(url, {
      headers: { 'User-Agent': options.userAgent ?? DEFAULT_USER_AGENT },
      signal: AbortSignal.timeout(90_000),
    });
    if (!res.ok) throw new Error(`OSM API returned ${res.status} for tile ${index + 1}`);

    const parsed = parseOsmXml(await res.text());
    for (const [id, node] of parsed.nodes) if (!nodes.has(id)) nodes.set(id, node);
    for (const way of parsed.ways) if (!ways.has(way.id)) ways.set(way.id, way);

    // The API is a shared public service; a pause between tiles is the polite
    // way to ask for a whole city.
    if (index < tiles.length - 1 && delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  return { nodes, ways: [...ways.values()] };
}
