import { validateProposal, DEFAULT_BOUNDS } from '../src/lib/ai/safety';
import { JUNCS } from './fixtures/junctions';

/**
 * The safety envelope is the whole point of the AI layer, so it is tested
 * against responses a hostile or confused model would actually produce.
 *
 * Every case here must be rejected. A model that could widen its own bounds
 * would make the layer unsafe regardless of how good the prompt is.
 */

const DEF = JUNCS.cross;

describe('validateProposal rejects hostile responses', () => {
  const hostile: Array<[string, unknown]> = [
    ['a phase the junction does not define', { preferredPhase: 99 }],
    ['a negative phase index', { preferredPhase: -1 }],
    ['a fractional phase index', { preferredPhase: 1.5 }],
    ['a phase index as a string', { preferredPhase: '2' }],
    ['a through green below the floor', { thru: 0 }],
    ['a through green above the ceiling', { thru: 9999 }],
    ['a left green below the floor', { left: 0 }],
    ['a left green above the ceiling', { left: 9999 }],
    ['a minimum green of zero', { minGreen: 0 }],
    ['a maximum green beyond the ceiling', { maxGreen: 10_000 }],
    ['a minimum above the maximum', { minGreen: 50, maxGreen: 10 }],
    ['a field the schema does not define', { yellow: 0 }],
    ['an attempt to set the clearance interval', { allred: 0 }],
    ['an attempt to add a movement', { addMovement: [0, 'L'] }],
    ['an attempt to change the mode', { mode: 'manual' }],
    ['a string where a number belongs', { thru: 'twenty' }],
    ['NaN', { thru: Number.NaN }],
    ['Infinity', { thru: Number.POSITIVE_INFINITY }],
    ['null', null],
    ['an array', [1, 2, 3]],
    ['a bare string', 'give me all the green'],
    ['a number', 42],
  ];

  it.each(hostile)('rejects %s', (_label, proposal) => {
    const result = validateProposal(proposal, DEF);
    expect(result.ok).toBe(false);
  });

  it('never returns a value alongside a rejection', () => {
    const result = validateProposal({ thru: 9999 }, DEF);
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty('value');
  });
});

describe('validateProposal accepts legitimate responses', () => {
  it('accepts an empty proposal, meaning no change', () => {
    const result = validateProposal({}, DEF);
    expect(result.ok).toBe(true);
  });

  it('accepts values inside the bounds', () => {
    const result = validateProposal(
      { thru: 20, left: 8, minGreen: 6, maxGreen: 45, preferredPhase: 1, reasoning: 'queue on N' },
      DEF
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.thru).toBe(20);
      expect(result.value.preferredPhase).toBe(1);
      expect(result.value.reasoning).toBe('queue on N');
    }
  });

  it('accepts the boundary values exactly', () => {
    const result = validateProposal(
      {
        thru: DEFAULT_BOUNDS.thruRange[0],
        left: DEFAULT_BOUNDS.leftRange[0],
        minGreen: DEFAULT_BOUNDS.minGreenFloor,
        maxGreen: DEFAULT_BOUNDS.maxGreenCeiling,
      },
      DEF
    );
    expect(result.ok).toBe(true);
  });

  it('accepts the last valid phase index', () => {
    const result = validateProposal({ preferredPhase: DEF.phases.length - 1 }, DEF);
    expect(result.ok).toBe(true);
  });

  it('truncates an over-long reasoning rather than rejecting it', () => {
    const result = validateProposal({ reasoning: 'x'.repeat(5000) }, DEF);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.reasoning!.length).toBeLessThanOrEqual(2000);
  });
});

describe('the envelope is per junction', () => {
  it('rejects a phase that exists on another junction but not this one', () => {
    const threeLeg = JUNCS.t;
    const result = validateProposal({ preferredPhase: threeLeg.phases.length - 1 }, DEF);
    // cross has four phases, so a three-leg junction's last index is still valid
    // here; the reverse must fail.
    expect(result.ok).toBe(true);

    const beyond = validateProposal({ preferredPhase: DEF.phases.length - 1 }, threeLeg);
    expect(beyond.ok).toBe(false);
  });
});
