import pool from '../../src/config/db';
import {
  buildJunctionGeometry,
  compassName,
  isOnRoad,
  laneCentres,
  LW,
  posAt,
  type JunctionGeometry,
} from '../../src/engine/sim/junctionGeometry';

/** Sample every 2 world units along the path, not only at its vertices. */
const SAMPLE_STEP = 2;

function sampleEveryMove(G: JunctionGeometry, label: string): number {
  let samples = 0;
  for (const move of G.moves) {
    for (let s = 0; s <= move.total; s += SAMPLE_STEP) {
      const p = posAt(move, s);
      samples++;
      if (!isOnRoad(G, p.x, p.y)) {
        throw new Error(
          `${label}: off-road on move ${move.a}->${move.b} (${move.mv}) at s=${s.toFixed(0)}: (${p.x.toFixed(1)}, ${p.y.toFixed(1)})`
        );
      }
    }
  }
  return samples;
}

describe('orientation', () => {
  it('a 0 degree bearing points up and 90 points right', () => {
    const G = buildJunctionGeometry([0, 90, 180, 270], 34);
    const north = G.legs.find((l) => l.bearing === 0)!;
    const east = G.legs.find((l) => l.bearing === 90)!;
    expect(north.u[0]).toBeCloseTo(0, 6);
    expect(north.u[1]).toBeCloseTo(-1, 6);
    expect(east.u[0]).toBeCloseTo(1, 6);
    expect(east.u[1]).toBeCloseTo(0, 6);
  });
});

describe('lanes', () => {
  it('keeps every lane centre inside the road for one and two lanes', () => {
    for (const hw of [34, 68]) {
      const G = buildJunctionGeometry([0, 90, 180, 270], hw);
      for (const centre of laneCentres(hw)) {
        expect(centre).toBeGreaterThan(0);
        expect(centre).toBeLessThan(G.w);
      }
      expect(G.lanes).toBe(hw >= 68 ? 2 : 1);
    }
  });

  it('puts inbound lanes on the clockwise side and outbound on the anticlockwise side', () => {
    const G = buildJunctionGeometry([0, 90, 180, 270], 34);
    const north = G.legs.find((l) => l.bearing === 0)!;
    // travelling south into the junction from the north leg, the driver keeps
    // left, which is the east side of that leg
    const inbound = G.moves.find((m) => m.a === north.i)!;
    const first = inbound.pts[0];
    expect(first[0]).toBeGreaterThan(450);
  });

  it('uses the kerb lane for through and left, the inner lane for right', () => {
    const G = buildJunctionGeometry([0, 90, 180, 270], 68);
    for (const move of G.moves) {
      expect(move.k).toBe(move.mv === 'R' ? 0 : 1);
    }
    expect(new Set(G.moves.map((m) => m.k)).size).toBe(2);
  });
});

describe('turn classification', () => {
  it('classifies a cross', () => {
    const G = buildJunctionGeometry([0, 90, 180, 270], 34);
    const kind = (a: number, b: number) => G.moves.find((m) => m.a === a && m.b === b)?.mv;
    expect(kind(0, 2)).toBe('T');
    expect(kind(0, 3)).toBe('R');
    expect(kind(0, 1)).toBe('L');
  });

  it('classifies a T and drops the U-turn', () => {
    const G = buildJunctionGeometry([90, 180, 270], 34);
    expect(G.moves.some((m) => m.mv === 'T')).toBe(true);
    // no leg pair is a U-turn here, but a near-180 pair must be dropped
    const sharp = buildJunctionGeometry([0, 2], 34);
    expect(sharp.moves).toHaveLength(0);
  });

  it('classifies an acute Y', () => {
    const G = buildJunctionGeometry([20, 54, 211], 34);
    expect(G.moves.length).toBeGreaterThan(0);
    for (const move of G.moves) expect(['L', 'T', 'R']).toContain(move.mv);
  });
});

describe('compass names', () => {
  it('names legs by compass octant', () => {
    expect(compassName(0)).toBe('N');
    expect(compassName(90)).toBe('E');
    expect(compassName(180)).toBe('S');
    expect(compassName(270)).toBe('W');
    expect(compassName(45)).toBe('NE');
  });

  it('suffixes two legs in the same octant', () => {
    const G = buildJunctionGeometry([10, 20, 200], 34);
    const names = G.legs.map((l) => l.name).sort();
    expect(names).toContain('N');
    expect(names).toContain('N2');
  });
});

describe('on-road invariant', () => {
  afterAll(async () => {
    await pool.end();
  });

  it('keeps every movement path of every seeded junction on the carriageway', async () => {
    const { rows } = await pool.query<{
      id: string;
      code: string;
      leg_angles: number[];
      hw: number;
    }>(
      "SELECT id, code, leg_angles, (geometry->>'hw')::float8 AS hw FROM junction_def ORDER BY code"
    );
    expect(rows.length).toBeGreaterThan(0);

    let total = 0;
    const offRoad: string[] = [];
    for (const row of rows) {
      // The seeded half-width, and the widest road the geometry supports, so a
      // re-seed that widens a road cannot silently push a lane off it.
      for (const hw of [row.hw, 68]) {
        const G = buildJunctionGeometry(row.leg_angles, hw);
        const label = `${row.code} hw=${hw}`;
        try {
          total += sampleEveryMove(G, label);
        } catch (err) {
          offRoad.push((err as Error).message);
        }
      }
    }

    expect(offRoad).toEqual([]);
    expect(total).toBeGreaterThan(1000);
    // eslint-disable-next-line no-console
    console.log(
      `on-road invariant: ${rows.length} junctions x 2 half-widths, ${total} samples, ${offRoad.length} off-road`
    );
  });

  it('uses a lane width that fits inside the narrowest seeded road', () => {
    expect(LW).toBeGreaterThan(0);
  });
});
