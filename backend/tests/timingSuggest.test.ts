import { phaseFlows } from '../src/lib/timing/suggest';
import type { JunctionDef, JunctionPhase } from '../src/models/junction.model';

/**
 * How a leg's traffic is shared between the phases that serve it.
 *
 * The suggestion and the console's own estimate both start here, so a phase
 * that takes a leg's right turns along with everything else must not be
 * charged twice, and a phase that runs beside a protected right turn must not
 * be charged the right turn's traffic as well.
 */

const junction = (phases: JunctionPhase[], hw: number): JunctionDef => ({
  id: 'test-junction',
  code: 'T00',
  name: 'Test junction',
  shape: 'cross',
  legs: 4,
  leg_angles: [0, 90, 180, 270],
  leg_names: ['N', 'E', 'S', 'W'],
  leg_full: ['NORTH', 'EAST', 'SOUTH', 'WEST'],
  map_pos: { lat: 24.3, lng: 88.5 },
  geometry: { hw },
  phases,
  move_w: { L: 1, T: 1, R: 1, '*': 1 },
  created_at: new Date(),
});

const phase = (name: string, moves: JunctionPhase['moves']): JunctionPhase => ({
  name,
  short: name,
  dur: 'thru',
  moves,
});

describe('the traffic each phase carries', () => {
  it('gives a phase that takes every movement of a leg all of its traffic', () => {
    const def = junction(
      [
        phase('N all movements', [
          [0, 'T'],
          [0, 'L'],
          [0, 'R'],
        ]),
      ],
      68
    );

    const [first] = phaseFlows(def, [500, 0, 0, 0]);
    expect(first.moves).toEqual([{ leg: 0, flow: 500, lanes: 2 }]);
    expect(first.flow).toBe(500);
    expect(first.lanes).toBe(2);
  });

  it('splits a leg between a protected right turn and the phase beside it', () => {
    const def = junction(
      [
        phase('N through + left', [
          [0, 'T'],
          [0, 'L'],
        ]),
        phase('N right', [[0, 'R']]),
      ],
      68
    );

    const [through, right] = phaseFlows(def, [500, 0, 0, 0]);
    expect(through.moves).toEqual([{ leg: 0, flow: 400, lanes: 2 }]);
    // The right turn runs on its own, in one lane.
    expect(right.moves).toEqual([{ leg: 0, flow: 100, lanes: 1 }]);
    expect(right.flow).toBe(100);
    expect(right.lanes).toBe(1);
  });

  it('takes everything from a leg no phase serves right turns from', () => {
    const def = junction(
      [
        phase('N all movements', [
          [0, 'T'],
          [0, 'R'],
        ]),
        phase('W through + left', [
          [2, 'T'],
          [2, 'L'],
        ]),
      ],
      68
    );

    const [north, west] = phaseFlows(def, [0, 0, 500, 0]);
    expect(north.moves).toEqual([{ leg: 0, flow: 0, lanes: 2 }]);
    expect(west.moves).toEqual([{ leg: 2, flow: 500, lanes: 2 }]);
  });

  it('reports every leg the phase serves, and the busiest as its flow', () => {
    const def = junction(
      [
        phase('E · W through + left', [
          [0, 'T'],
          [0, 'L'],
          [2, 'T'],
          [2, 'L'],
        ]),
        phase('E · W right', [
          [0, 'R'],
          [2, 'R'],
        ]),
      ],
      68
    );

    const [through] = phaseFlows(def, [300, 0, 700, 0]);
    expect(through.moves).toEqual([
      { leg: 0, flow: 240, lanes: 2 },
      { leg: 2, flow: 560, lanes: 2 },
    ]);
    expect(through.flow).toBe(560);
  });
});
