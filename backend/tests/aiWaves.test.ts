import {
  corridorPhase,
  findCorridors,
  planWave,
  waveAction,
  type CorridorLink,
  type JunctionPhase,
} from '../src/lib/ai/analysers/waves';

/**
 * Green waves, as pure functions: which chains of junctions are corridors, and
 * what offsets a progression speed implies. Applying them is a controller
 * change this build does not make, so these tests stop at the plan.
 */

const PHASES: JunctionPhase[] = [
  { name: 'NE ALL MOVEMENTS', dur: 'thru', moves: [[0, 'T']] },
  {
    name: 'SW ALL MOVEMENTS',
    dur: 'thru',
    moves: [
      [1, 'T'],
      [1, 'L'],
    ],
  },
  { name: 'W ALL MOVEMENTS', dur: 'left', moves: [[2, 'L']] },
];

function link(a: string, b: string, lengthM: number, road = 'Greater Road'): CorridorLink {
  return { aId: a, bId: b, aLeg: 0, bLeg: 1, road, lengthM };
}

describe('finding corridors', () => {
  it('needs three junctions on one road', () => {
    const two = findCorridors([link('A', 'B', 400)]);
    expect(two).toEqual([]);

    const three = findCorridors([link('A', 'B', 400), link('B', 'C', 380)]);
    expect(three).toHaveLength(1);
    expect(three[0].junctionIds).toHaveLength(3);
    expect(three[0].lengths.sort()).toEqual([380, 400]);
    expect(three[0].totalLengthM).toBe(780);
  });

  it('ignores stubs, unnamed links and links of no length', () => {
    const links: CorridorLink[] = [
      link('A', 'B', 400),
      { aId: 'B', bId: '', aLeg: 0, bLeg: 0, road: 'Greater Road', lengthM: 200 },
      { ...link('B', 'C', 380), road: '' },
      { ...link('C', 'D', 300), lengthM: 0 },
    ];
    expect(findCorridors(links)).toEqual([]);
  });

  it('reports a corridor once, whichever end it is walked from', () => {
    const corridors = findCorridors([link('A', 'B', 400), link('B', 'C', 380)]);
    expect(corridors).toHaveLength(1);
    expect([...corridors[0].junctionIds].sort()).toEqual(['A', 'B', 'C']);
  });

  it('keeps roads apart', () => {
    const corridors = findCorridors([
      link('A', 'B', 400),
      link('B', 'C', 380),
      link('C', 'D', 300, 'Natore Road'),
    ]);
    expect(corridors.map((corridor) => corridor.road)).toEqual(['Greater Road']);
  });
});

describe('planning a wave', () => {
  const corridor = findCorridors([link('A', 'B', 420), link('B', 'C', 380)])[0];
  const LEG_NAMES = ['NE', 'SW', 'W'];
  const junctions = [
    {
      junctionId: 'A',
      code: 'T01',
      phases: PHASES,
      legNames: LEG_NAMES,
      greens: PHASES.map(() => 14),
    },
    {
      junctionId: 'B',
      code: 'T15',
      phases: PHASES,
      legNames: LEG_NAMES,
      greens: PHASES.map(() => 14),
    },
    {
      junctionId: 'C',
      code: 'T20',
      phases: PHASES,
      legNames: LEG_NAMES,
      greens: PHASES.map(() => 14),
    },
  ];

  it('starts each junction as the vehicle reaches it', () => {
    const plan = planWave(corridor, junctions, { speedKmh: 30 });
    expect(plan).not.toBeNull();
    // 30 km/h is 8.33 m/s: 420 m takes 50.4 s, and 800 m takes 96 s.
    expect(plan!.junctions[0].offsetS).toBe(0);
    expect(plan!.junctions[1].offsetS).toBeCloseTo(50.4, 1);
    expect(plan!.junctions[2].offsetS).toBeCloseTo(96, 1);
    expect(plan!.junctions[2].distanceM).toBe(800);
  });

  it('is quicker at a higher progression speed', () => {
    const slow = planWave(corridor, junctions, { speedKmh: 30 })!;
    const fast = planWave(corridor, junctions, { speedKmh: 50 })!;
    expect(fast.junctions[1].offsetS).toBeLessThan(slow.junctions[1].offsetS);
  });

  it('picks the phase that serves the through movement on the arrival leg', () => {
    const plan = planWave(corridor, junctions)!;
    // Every link arrives on leg 1, which is the second phase here.
    expect(plan.junctions[1].phaseIndex).toBe(1);
    expect(plan.junctions[1].phaseName).toBe('SW ALL MOVEMENTS');
    expect(plan.junctions[1].greenS).toBe(14);
  });

  it('says nothing when a junction cannot serve the corridor', () => {
    const blocked = [
      junctions[0],
      {
        ...junctions[1],
        phases: [{ name: 'ONLY LEFT', dur: 'left', moves: [[1, 'L']] }] as JunctionPhase[],
      },
      junctions[2],
    ];
    expect(planWave(corridor, blocked)).toBeNull();
  });

  it('carries the plan the diagram is drawn from', () => {
    const plan = planWave(corridor, junctions)!;
    const action = waveAction(plan, corridor) as {
      wave: { road: string; speedKmh: number; cycleS: number; junctions: Array<{ code: string }> };
    };
    expect(action.wave.road).toBe('Greater Road');
    expect(action.wave.speedKmh).toBe(30);
    expect(action.wave.cycleS).toBe(90);
    expect(action.wave.junctions.map((junction) => junction.code)).toEqual(['T01', 'T15', 'T20']);
  });
});

describe('finding the corridor phase', () => {
  it('prefers a through movement and falls back to none', () => {
    expect(corridorPhase(PHASES, 0)?.index).toBe(0);
    expect(corridorPhase(PHASES, 1)?.index).toBe(1);
    // Leg 2 only has a left-turn phase, so it cannot carry a wave.
    expect(corridorPhase(PHASES, 2)).toBeNull();
  });
});
