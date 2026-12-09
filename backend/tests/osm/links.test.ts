import {
  buildRoadGraph,
  deriveLinks,
  legForAngles,
  MIN_STUB_LENGTH_M,
  STUB_LENGTH_M,
  WALK_MAX_LENGTH_M,
  type WalkJunction,
  type WalkNode,
  type WalkWay,
} from '../../src/lib/osm/links';

const DEG = 111_320;

/** A node `metres` north of `from`. */
function north(from: WalkNode, metres: number): WalkNode {
  return { lat: from.lat + metres / DEG, lon: from.lon };
}

/** A node `metres` east of `from` at the same latitude. */
function east(from: WalkNode, metres: number): WalkNode {
  return {
    lat: from.lat,
    lon: from.lon + metres / (DEG * Math.cos((from.lat * Math.PI) / 180)),
  };
}

/** Node ids are the 1-based index into `nodes`. */
function graphOf(nodes: WalkNode[], ways: WalkWay[]) {
  const map = new Map<number, WalkNode>(nodes.map((n, i) => [i + 1, n]));
  return buildRoadGraph(map, ways, new Set(['primary']));
}

function junction(nodeId: number, id: string, angles: number[]): WalkJunction {
  return { nodeId, id, angles };
}

const straight = (count: number, tags: Record<string, string> = {}): WalkWay => ({
  nodes: Array.from({ length: count }, (_, i) => i + 1),
  tags: { highway: 'primary', ...tags },
});

describe('legForAngles', () => {
  it('picks the leg closest to the bearing', () => {
    expect(legForAngles([0, 90, 180, 270], 10)).toBe(0);
    expect(legForAngles([0, 90, 180, 270], 85)).toBe(1);
    // 350 is closer to 0 than to 270
    expect(legForAngles([0, 90, 180, 270], 350)).toBe(0);
  });
});

describe('deriveLinks', () => {
  it('finds a link between two junctions on one straight road', () => {
    const a: WalkNode = { lat: 24.37, lon: 88.6 };
    const mid = north(a, 200);
    const b = north(mid, 200);
    const graph = graphOf([a, mid, b], [straight(3, { 'name:en': 'Greater Road' })]);

    const { links, stubs } = deriveLinks(graph, [
      junction(1, 'osm1', [0, 120, 240]),
      junction(3, 'osm3', [180, 300, 60]),
    ]);

    expect(stubs).toHaveLength(0);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ a: 'osm1', b: 'osm3', road: 'Greater Road' });
    expect(links[0].lengthM).toBeGreaterThan(380);
    expect(links[0].lengthM).toBeLessThan(420);
    // the walk leaves A heading north, so it belongs to A's north leg
    expect(links[0].aLeg).toBe(0);
    // and arrives at B from the south, so it belongs to B's south leg
    expect(links[0].bLeg).toBe(0);
    expect(links[0].coords[0][0]).toBeCloseTo(a.lon, 6);
    const last = links[0].coords[links[0].coords.length - 1];
    expect(last[1]).toBeCloseTo(b.lat, 6);
  });

  it('prefers the English road name over the local one', () => {
    const a: WalkNode = { lat: 24.37, lon: 88.6 };
    const b = north(a, 300);
    const graph = graphOf(
      [a, b],
      [
        {
          nodes: [1, 2],
          tags: { highway: 'primary', name: 'গ্রেটার রোড', 'name:en': 'Greater Road' },
        },
      ]
    );

    const { links } = deriveLinks(graph, [
      junction(1, 'osm1', [0, 120, 240]),
      junction(2, 'osm2', [180, 300, 60]),
    ]);
    expect(links[0].road).toBe('Greater Road');
  });

  it('does not store the same walk twice when both ends find it', () => {
    const a: WalkNode = { lat: 24.37, lon: 88.6 };
    const b = north(a, 300);
    const graph = graphOf([a, b], [straight(2)]);

    const { links } = deriveLinks(graph, [
      junction(1, 'osm1', [0, 120, 240]),
      junction(2, 'osm2', [180, 300, 60]),
    ]);

    expect(links).toHaveLength(1);
  });

  it('keeps both carriageways of a dual road', () => {
    // Two ways between the same pair of junctions, each with its own midpoint,
    // so the walks are distinguishable by the nodes they pass through.
    const a: WalkNode = { lat: 24.37, lon: 88.6 };
    const b = north(a, 300);
    const mid1 = north(a, 150);
    const mid2 = east(north(a, 150), 12);
    const graph = graphOf(
      [a, mid1, b, mid2],
      [
        { nodes: [1, 2, 3], tags: { highway: 'primary' } },
        { nodes: [1, 4, 3], tags: { highway: 'primary' } },
      ]
    );

    const { links } = deriveLinks(graph, [
      junction(1, 'osm1', [0, 120, 240]),
      junction(3, 'osm2', [180, 300, 60]),
    ]);

    expect(links).toHaveLength(2);
  });

  it('cuts a walk that reaches no junction into a stub', () => {
    // A real way has a vertex every few tens of metres, so truncating at the
    // first vertex past the limit lands close to it.
    const a: WalkNode = { lat: 24.37, lon: 88.6 };
    const nodes: WalkNode[] = [a];
    for (let i = 0; i < 10; i++) nodes.push(north(nodes[i], 60));
    const graph = graphOf(nodes, [straight(nodes.length, { name: 'Natore Road' })]);

    const { links, stubs } = deriveLinks(graph, [junction(1, 'osm1', [0, 120, 240])]);

    expect(links).toHaveLength(0);
    expect(stubs).toHaveLength(1);
    expect(stubs[0]).toMatchObject({ a: 'osm1', road: 'Natore Road' });
    expect(stubs[0].lengthM).toBeLessThanOrEqual(STUB_LENGTH_M + 60);
    expect(stubs[0].lengthM).toBeGreaterThan(MIN_STUB_LENGTH_M);
    expect(stubs[0].coords.length).toBeLessThan(nodes.length);
  });

  it('drops a stub shorter than the minimum', () => {
    const a: WalkNode = { lat: 24.37, lon: 88.6 };
    const near = north(a, 10);
    const graph = graphOf([a, near], [straight(2)]);

    const { stubs } = deriveLinks(graph, [junction(1, 'osm1', [0, 120, 240])]);
    expect(stubs).toHaveLength(0);
  });

  it('stops a walk that turns more than 55 degrees', () => {
    const a: WalkNode = { lat: 24.37, lon: 88.6 };
    const corner = north(a, 100);
    const turn = east(corner, 200);
    const far = north(turn, 100);
    const graph = graphOf([a, corner, turn, far], [straight(4)]);

    const { links, stubs } = deriveLinks(graph, [junction(1, 'osm1', [0, 120, 240])]);

    // The right-angle turn ends the walk, so it never reaches node 4 and never
    // becomes a link.
    expect(links).toHaveLength(0);
    expect(stubs).toHaveLength(1);
  });

  it('stops a walk that exceeds the maximum length', () => {
    const a: WalkNode = { lat: 24.37, lon: 88.6 };
    const nodes: WalkNode[] = [a];
    for (let i = 0; i < 10; i++) nodes.push(north(nodes[i], 120));
    const graph = graphOf(nodes, [straight(nodes.length)]);

    const { links } = deriveLinks(graph, [
      junction(1, 'osm1', [0, 120, 240]),
      junction(nodes.length, 'osmLast', [180, 300, 60]),
    ]);

    expect(links).toHaveLength(0);
    expect(WALK_MAX_LENGTH_M).toBeLessThan(120 * 10);
  });

  it('ignores ways outside the walked road classes', () => {
    const a: WalkNode = { lat: 24.37, lon: 88.6 };
    const b = north(a, 300);
    const map = new Map<number, WalkNode>([
      [1, a],
      [2, b],
    ]);
    const graph = buildRoadGraph(
      map,
      [{ nodes: [1, 2], tags: { highway: 'footway' } }],
      new Set(['primary'])
    );

    const { links, stubs } = deriveLinks(graph, [
      junction(1, 'osm1', [0, 120, 240]),
      junction(2, 'osm2', [180, 300, 60]),
    ]);
    expect(links).toHaveLength(0);
    expect(stubs).toHaveLength(0);
  });
});
