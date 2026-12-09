import { fetchOsmApiTiled, splitBbox } from '../../src/lib/osm/tiles';
import type { Bbox } from '../../src/lib/osm/types';

const RAJSHAHI: Bbox = { south: 24.35, west: 88.57, north: 24.39, east: 88.64 };

function xml(nodes: Array<[number, number, number]>, ways: Array<[number, number[]]>): string {
  const nodeXml = nodes
    .map(([id, lat, lon]) => `<node id="${id}" lat="${lat}" lon="${lon}"/>`)
    .join('');
  const wayXml = ways
    .map(
      ([id, refs]) =>
        `<way id="${id}">${refs.map((r) => `<nd ref="${r}"/>`).join('')}<tag k="highway" v="primary"/></way>`
    )
    .join('');
  return `<osm>${nodeXml}${wayXml}</osm>`;
}

describe('splitBbox', () => {
  it('cuts the box into the requested grid', () => {
    const tiles = splitBbox(RAJSHAHI, 4, 4);
    expect(tiles).toHaveLength(16);
  });

  it('covers the whole box with no gaps or overlaps', () => {
    const tiles = splitBbox(RAJSHAHI, 4, 4);
    expect(Math.min(...tiles.map((t) => t.south))).toBeCloseTo(RAJSHAHI.south, 10);
    expect(Math.min(...tiles.map((t) => t.west))).toBeCloseTo(RAJSHAHI.west, 10);
    expect(Math.max(...tiles.map((t) => t.north))).toBeCloseTo(RAJSHAHI.north, 10);
    expect(Math.max(...tiles.map((t) => t.east))).toBeCloseTo(RAJSHAHI.east, 10);
  });

  it('makes tiles no larger than the requested size', () => {
    const tiles = splitBbox(RAJSHAHI, 4, 4);
    for (const tile of tiles) {
      expect(tile.north - tile.south).toBeLessThanOrEqual(0.01 + 1e-9);
      expect(tile.east - tile.west).toBeLessThanOrEqual(0.0175 + 1e-9);
    }
  });
});

describe('fetchOsmApiTiled', () => {
  it('requests one URL per tile and merges the results by id', async () => {
    const requested: string[] = [];
    const responses = [
      xml(
        [
          [1, 24.36, 88.58],
          [2, 24.361, 88.581],
        ],
        [[10, [1, 2]]]
      ),
      xml(
        [
          [2, 24.361, 88.581],
          [3, 24.362, 88.582],
        ],
        [
          [10, [1, 2]],
          [11, [2, 3]],
        ]
      ),
    ];

    const fetchImpl = (async (url: string) => {
      requested.push(url);
      return {
        ok: true,
        status: 200,
        text: async () => responses[requested.length - 1],
      } as Response;
    }) as unknown as typeof fetch;

    const data = await fetchOsmApiTiled(RAJSHAHI, {
      fetchImpl,
      delayMs: 0,
      columns: 2,
      rows: 1,
    });

    expect(requested).toHaveLength(2);
    expect(requested[0]).toContain('api.openstreetmap.org/api/0.6/map?bbox=');
    // node 2 and way 10 appear in both tiles; each is stored once
    expect([...data.nodes.keys()].sort()).toEqual([1, 2, 3]);
    expect(data.ways.map((w) => w.id).sort()).toEqual([10, 11]);
  });

  it('reports progress once per tile', async () => {
    const seen: Array<[number, number]> = [];
    const fetchImpl = (async () =>
      ({
        ok: true,
        status: 200,
        text: async () => '<osm/>',
      }) as Response) as unknown as typeof fetch;

    await fetchOsmApiTiled(RAJSHAHI, {
      fetchImpl,
      delayMs: 0,
      columns: 2,
      rows: 2,
      onTile: (_tile, index, total) => seen.push([index, total]),
    });

    expect(seen).toEqual([
      [1, 4],
      [2, 4],
      [3, 4],
      [4, 4],
    ]);
  });

  it('fails loudly when a tile is refused', async () => {
    const fetchImpl = (async () =>
      ({ ok: false, status: 400, text: async () => '' }) as Response) as unknown as typeof fetch;

    await expect(
      fetchOsmApiTiled(RAJSHAHI, { fetchImpl, delayMs: 0, columns: 2, rows: 1 })
    ).rejects.toThrow(/OSM API returned 400/);
  });

  it('sends a descriptive user agent', async () => {
    let headers: Record<string, string> = {};
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      headers = (init?.headers ?? {}) as Record<string, string>;
      return { ok: true, status: 200, text: async () => '<osm/>' } as Response;
    }) as unknown as typeof fetch;

    await fetchOsmApiTiled(RAJSHAHI, { fetchImpl, delayMs: 0, columns: 1, rows: 1 });
    expect(headers['User-Agent']).toContain('greenwave-seed');
  });
});
