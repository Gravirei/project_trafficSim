import { buildJunctionGeometry as buildBackend } from '../../src/engine/sim/junctionGeometry';
// The frontend copy is a verbatim duplicate: the backend is CommonJS with
// `rootDir: ./src` and the frontend resolves through a bundler, so a shared
// module is not practical. This test is what keeps the two honest.
import { buildJunctionGeometry as buildFrontend } from '../../../frontend/src/lib/sim/junctionGeometry';

const CASES: Array<{ bearings: number[]; hw: number }> = [
  { bearings: [19, 101, 198, 279], hw: 34 },
  { bearings: [99, 176, 277, 355], hw: 68 },
  { bearings: [93, 192, 280], hw: 34 },
  { bearings: [63, 133, 275, 301], hw: 34 },
  { bearings: [20, 54, 211], hw: 34 },
  { bearings: [65, 253, 283, 359], hw: 34 },
  { bearings: [0, 90, 180, 270], hw: 34 },
  { bearings: [0, 90, 180, 270], hw: 68 },
];

describe('geometry parity between backend and frontend', () => {
  it('produces identical paths for every case', () => {
    for (const { bearings, hw } of CASES) {
      const a = buildBackend(bearings, hw);
      const b = buildFrontend(bearings, hw);
      expect(b.lanes).toBe(a.lanes);
      expect(b.w).toBe(a.w);
      expect(b.moves.length).toBe(a.moves.length);
      for (let i = 0; i < a.moves.length; i++) {
        expect(b.moves[i].a).toBe(a.moves[i].a);
        expect(b.moves[i].b).toBe(a.moves[i].b);
        expect(b.moves[i].mv).toBe(a.moves[i].mv);
        expect(b.moves[i].k).toBe(a.moves[i].k);
        expect(b.moves[i].pts).toEqual(a.moves[i].pts);
        expect(b.moves[i].cum).toEqual(a.moves[i].cum);
        expect(b.moves[i].stopS).toBe(a.moves[i].stopS);
        expect(b.moves[i].clearS).toBe(a.moves[i].clearS);
      }
    }
  });

  it('produces identical leg names and stop lines', () => {
    for (const { bearings, hw } of CASES) {
      const a = buildBackend(bearings, hw);
      const b = buildFrontend(bearings, hw);
      expect(b.legs.map((l) => l.name)).toEqual(a.legs.map((l) => l.name));
      expect(b.legs.map((l) => l.stop)).toEqual(a.legs.map((l) => l.stop));
    }
  });
});
