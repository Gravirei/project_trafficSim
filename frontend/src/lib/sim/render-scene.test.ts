import { describe, expect, it } from 'vitest';
import { buildJunctionGeometry } from './junctionGeometry';
import { headSignals } from './render-scene';
import type { JunctionDef } from './types';

/**
 * T14 (a skewed cross) and T16 (a T), copied from `junction_def` after the
 * Rajshahi re-seed. Keeping them here makes the test deterministic and lets it
 * run without a database.
 */
const T14: JunctionDef = {
  id: 'osm2157270760',
  code: 'T14',
  name: 'Jalaluddin Ahmad Road',
  shape: 'cross',
  legs: [19, 101, 198, 279],
  legNames: ['N', 'E', 'S', 'W'],
  hw: 34,
  phases: [
    {
      name: 'N · S THROUGH + LEFT',
      short: 'N · S·T+L',
      dur: 'thru',
      moves: [
        [0, 'T'],
        [2, 'T'],
        [0, 'L'],
        [2, 'L'],
      ],
    },
    {
      name: 'N · S RIGHT',
      short: 'N · S·R',
      dur: 'left',
      moves: [
        [0, 'R'],
        [2, 'R'],
      ],
    },
    {
      name: 'E · W THROUGH + LEFT',
      short: 'E · W·T+L',
      dur: 'thru',
      moves: [
        [1, 'T'],
        [3, 'T'],
        [1, 'L'],
        [3, 'L'],
      ],
    },
    {
      name: 'E · W RIGHT',
      short: 'E · W·R',
      dur: 'left',
      moves: [
        [1, 'R'],
        [3, 'R'],
      ],
    },
  ],
} as unknown as JunctionDef;

const T16: JunctionDef = {
  id: 'osm9762427516',
  code: 'T16',
  name: 'Upashahar Road',
  shape: 't',
  legs: [93, 192, 280],
  legNames: ['E', 'S', 'W'],
  hw: 34,
  phases: [
    {
      name: 'E · W THROUGH + LEFT',
      short: 'E · W·T+L',
      dur: 'thru',
      moves: [
        [0, 'T'],
        [2, 'T'],
        [0, 'L'],
      ],
    },
    { name: 'E · W RIGHT', short: 'E · W·R', dur: 'left', moves: [[2, 'R']] },
    { name: 'S THROUGH + LEFT', short: 'S·T+L', dur: 'thru', moves: [[1, 'L']] },
    { name: 'S RIGHT', short: 'S·R', dur: 'left', moves: [[1, 'R']] },
  ],
} as unknown as JunctionDef;

const INTERVALS = ['G', 'Y', 'R'] as const;

/** Which legs a phase serves with the given movement kind. */
function servedLegs(def: JunctionDef, phase: number, kinds: string[]): number[] {
  return def.phases[phase].moves
    .filter((m) => kinds.includes(m[1] as string))
    .map((m) => m[0] as number);
}

describe.each([
  ['T14 cross', T14],
  ['T16 T', T16],
])('signal heads on %s', (_label, def) => {
  const G = buildJunctionGeometry(def.legs, def.hw as number);

  it('gives every approach a head with all three main lamps', () => {
    for (const phase of def.phases.keys()) {
      for (const interval of INTERVALS) {
        const heads = headSignals(def, G, phase, interval);
        expect(heads).toHaveLength(def.legs.length);
        for (const head of heads) {
          expect(['G', 'Y', 'R']).toContain(head.main);
        }
      }
    }
  });

  it('lights green only on the approaches the current phase serves', () => {
    for (const phase of def.phases.keys()) {
      const heads = headSignals(def, G, phase, 'G');
      const served = new Set(servedLegs(def, phase, ['T', 'L']));
      for (const head of heads) {
        expect(head.main).toBe(served.has(head.leg) ? 'G' : 'R');
      }
    }
  });

  it('shows amber only on the approaches whose phase is ending', () => {
    for (const phase of def.phases.keys()) {
      const heads = headSignals(def, G, phase, 'Y');
      const served = new Set(servedLegs(def, phase, ['T', 'L']));
      for (const head of heads) {
        expect(head.main).toBe(served.has(head.leg) ? 'Y' : 'R');
      }
    }
  });

  it('shows red on every head during all-red', () => {
    for (const phase of def.phases.keys()) {
      for (const head of headSignals(def, G, phase, 'R')) {
        expect(head.main).toBe('R');
      }
    }
  });

  it('gives the arrow lamp only to approaches that have a right turn', () => {
    for (const phase of def.phases.keys()) {
      for (const head of headSignals(def, G, phase, 'G')) {
        const hasRight = G.moves.some((m) => m.a === head.leg && m.mv === 'R');
        expect(head.hasArrow).toBe(hasRight);
      }
    }
  });

  it('lights the arrow green only while the protected RIGHT phase is green', () => {
    for (const phase of def.phases.keys()) {
      const heads = headSignals(def, G, phase, 'G');
      const rightLegs = new Set(servedLegs(def, phase, ['R']));
      for (const head of heads) {
        expect(head.arrowLit).toBe(rightLegs.has(head.leg) ? 'G' : null);
      }
    }
  });

  it('lights the arrow amber on the right phase yellow, and dark otherwise', () => {
    for (const phase of def.phases.keys()) {
      const heads = headSignals(def, G, phase, 'Y');
      const rightLegs = new Set(servedLegs(def, phase, ['R']));
      for (const head of heads) {
        expect(head.arrowLit).toBe(rightLegs.has(head.leg) ? 'Y' : null);
      }
    }
    for (const phase of def.phases.keys()) {
      for (const head of headSignals(def, G, phase, 'R')) {
        expect(head.arrowLit).toBeNull();
      }
    }
  });

  it('never lights an arrow on an approach with no right turn', () => {
    for (const phase of def.phases.keys()) {
      for (const interval of INTERVALS) {
        for (const head of headSignals(def, G, phase, interval)) {
          if (!head.hasArrow) expect(head.arrowLit).toBeNull();
        }
      }
    }
  });
});

describe('T16 has a leg with no through movement', () => {
  const G = buildJunctionGeometry(T16.legs, T16.hw as number);

  it('still gives that leg a head that follows its left movement', () => {
    const heads = headSignals(T16, G, 2, 'G');
    const south = heads.find((h) => h.name === 'S')!;
    expect(south.main).toBe('G');
    const others = heads.filter((h) => h.name !== 'S');
    for (const head of others) expect(head.main).toBe('R');
  });
});
