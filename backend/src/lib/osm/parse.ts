/**
 * Reads the OSM API's XML map response.
 *
 * The OSM API only serves XML, and this project has no XML parser, so the
 * document is scanned with regular expressions. That is safe here because the
 * response is machine-generated and the shapes being matched are fixed.
 */

import { WALK_CLASSES, type OsmData, type OsmNode, type OsmWay } from './types';

const NODE_RE = /<node id="(\d+)"[^>]*lat="([\d.-]+)" lon="([\d.-]+)"/g;
const WAY_RE = /<way id="(\d+)"[\s\S]*?<\/way>/g;
const ND_RE = /<nd ref="(\d+)"/g;
const TAG_RE = /<tag k="([^"]+)" v="([^"]*)"/g;

/**
 * Returns every node and every way carrying a road class the street graph can
 * walk. Callers narrow further: junction selection uses the stricter
 * `ROAD_CLASSES`.
 */
export function parseOsmXml(xml: string): OsmData {
  const nodes = new Map<number, OsmNode>();
  const ways: OsmWay[] = [];

  for (const m of xml.matchAll(NODE_RE)) {
    nodes.set(Number(m[1]), { id: Number(m[1]), lat: Number(m[2]), lon: Number(m[3]) });
  }

  for (const block of xml.matchAll(WAY_RE)) {
    const id = Number(block[1]);
    const refs = [...block[0].matchAll(ND_RE)].map((n) => Number(n[1]));
    const tags: Record<string, string> = {};
    for (const t of block[0].matchAll(TAG_RE)) tags[t[1]] = t[2];
    if (refs.length > 1 && WALK_CLASSES.has(tags.highway ?? '')) {
      ways.push({ id, nodes: refs, tags });
    }
  }

  return { nodes, ways };
}
