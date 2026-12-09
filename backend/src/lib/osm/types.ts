/** Shared shapes for the OpenStreetMap data the junction seed works with. */

export interface OsmNode {
  id: number;
  lat: number;
  lon: number;
}

export interface OsmWay {
  id: number;
  nodes: number[];
  tags: Record<string, string>;
}

export interface OsmData {
  nodes: Map<number, OsmNode>;
  ways: OsmWay[];
}

export interface Bbox {
  south: number;
  west: number;
  north: number;
  east: number;
}

/**
 * Road classes a junction must be built from. A junction needs three or more
 * of these meeting at one node, so link roads are deliberately excluded: a
 * slip road touching a junction would add a leg that carries no through
 * traffic and change the phase plan.
 */
export const ROAD_CLASSES: ReadonlySet<string> = new Set([
  'primary',
  'secondary',
  'tertiary',
  'trunk',
]);

/**
 * Road classes the street graph is built from. Link roads are included here so
 * a walk can follow a slip road onto the carriageway it serves.
 */
export const WALK_CLASSES: ReadonlySet<string> = new Set([
  ...ROAD_CLASSES,
  'primary_link',
  'secondary_link',
  'tertiary_link',
  'trunk_link',
]);
