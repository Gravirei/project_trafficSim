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
const LIMITS = DEF.phases.map(() => ({ minGreen: 5, maxGreen: 60 }));

describe('validateProposal rejects hostile responses', () => {
  const hostile: Array<[string, unknown]> = [
    ['a phase the junction does not define', { preferredPhase: 99 }],
    ['a negative phase index', { preferredPhase: -1 }],
    ['a fractional phase index', { preferredPhase: 1.5 }],
    ['a phase index as a string', { preferredPhase: '2' }],
    // The limits and the fixed greens are set by people, whatever the model says.
    ['a through green', { thru: 20 }],
    ['a left green', { left: 8 }],
    ['a minimum green', { minGreen: 6 }],
    ['a maximum green', { maxGreen: 45 }],
    ['an attempt to set the clearance interval', { allred: 0 }],
    ['an attempt to set a fixed green per phase', { phases: [{ idx: 0, green: 30 }] }],
    ['a field the schema does not define', { yellow: 0 }],
    ['an attempt to add a movement', { addMovement: [0, 'L'] }],
    ['an attempt to change the mode', { mode: 'manual' }],
    // An AI range that would leave the limits people set.
    ['an AI range below the phase limit', { phases: [{ idx: 0, aiMinGreen: 4 }] }],
    ['an AI range above the phase limit', { phases: [{ idx: 0, aiMaxGreen: 61 }] }],
    ['an AI range that cannot open', { phases: [{ idx: 0, aiMinGreen: 30, aiMaxGreen: 30 }] }],
    ['a phase that does not exist', { phases: [{ idx: 9, aiMaxGreen: 30 }] }],
    ['a phase index as a string', { phases: [{ idx: '0', aiMaxGreen: 30 }] }],
    ['a string where a number belongs', { phases: [{ idx: 0, aiMaxGreen: 'thirty' }] }],
    ['NaN', { phases: [{ idx: 0, aiMaxGreen: Number.NaN }] }],
    ['Infinity', { phases: [{ idx: 0, aiMaxGreen: Number.POSITIVE_INFINITY }] }],
    ['phases that are not a list', { phases: { idx: 0 } }],
    ['null', null],
    ['an array', [1, 2, 3]],
    ['a bare string', 'give me all the green'],
    ['a number', 42],
  ];

  it.each(hostile)('rejects %s', (_label, proposal) => {
    const result = validateProposal(proposal, DEF, { phaseLimits: LIMITS });
    expect(result.ok).toBe(false);
  });

  it('never returns a value alongside a rejection', () => {
    const result = validateProposal({ thru: 9999 }, DEF, { phaseLimits: LIMITS });
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty('value');
  });

  it('says why a limit is refused', () => {
    const result = validateProposal({ maxGreen: 45 }, DEF, { phaseLimits: LIMITS });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('set by people');
  });
});

describe('validateProposal accepts legitimate responses', () => {
  it('accepts an empty proposal, meaning no change', () => {
    const result = validateProposal({}, DEF, { phaseLimits: LIMITS });
    expect(result.ok).toBe(true);
  });

  it('accepts AI ranges inside the limits', () => {
    const result = validateProposal(
      {
        phases: [
          { idx: 0, aiMinGreen: 8, aiMaxGreen: 40 },
          { idx: 2, aiMaxGreen: 30 },
        ],
        preferredPhase: 1,
        reasoning: 'queue on N',
      },
      DEF,
      { phaseLimits: LIMITS }
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.phases?.[0]).toEqual({ idx: 0, aiMinGreen: 8, aiMaxGreen: 40 });
      expect(result.value.phases?.[1]).toEqual({ idx: 2, aiMaxGreen: 30 });
      expect(result.value.preferredPhase).toBe(1);
      expect(result.value.reasoning).toBe('queue on N');
    }
  });

  it('accepts the boundary values exactly', () => {
    const result = validateProposal(
      {
        phases: [
          {
            idx: 0,
            aiMinGreen: DEFAULT_BOUNDS.minGreenFloor,
            aiMaxGreen: DEFAULT_BOUNDS.maxGreenCeiling,
          },
        ],
      },
      DEF,
      { phaseLimits: LIMITS }
    );
    expect(result.ok).toBe(true);
  });

  it('accepts the last valid phase index', () => {
    const result = validateProposal({ preferredPhase: DEF.phases.length - 1 }, DEF, {
      phaseLimits: LIMITS,
    });
    expect(result.ok).toBe(true);
  });

  it('truncates an over-long reasoning rather than rejecting it', () => {
    const result = validateProposal({ reasoning: 'x'.repeat(5000) }, DEF, { phaseLimits: LIMITS });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.reasoning!.length).toBeLessThanOrEqual(2000);
  });
});

describe('the envelope is per junction', () => {
  it('rejects a phase that exists on another junction but not this one', () => {
    const threeLeg = JUNCS.t;
    const result = validateProposal({ preferredPhase: threeLeg.phases.length - 1 }, DEF, {
      phaseLimits: LIMITS,
    });
    // cross has four phases, so a three-leg junction's last index is still valid
    // here; the reverse must fail.
    expect(result.ok).toBe(true);

    const beyond = validateProposal({ preferredPhase: DEF.phases.length - 1 }, threeLeg, {
      phaseLimits: threeLeg.phases.map(() => ({ minGreen: 5, maxGreen: 60 })),
    });
    expect(beyond.ok).toBe(false);
  });

  it('refuses an AI range that would leave this phase’s own limits', () => {
    const narrow = DEF.phases.map((_, idx) => ({ minGreen: 5, maxGreen: idx === 0 ? 30 : 60 }));
    const result = validateProposal({ phases: [{ idx: 0, aiMaxGreen: 45 }] }, DEF, {
      phaseLimits: narrow,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('5–30');
  });
});
