import { describe, expect, it } from 'vitest';
import { cycleLength, estimate, figureDelta, waitDelta, waitText } from './estimate';
import { changedFields, fieldKeys, readField, toPatch, valuesFromApi, writeField } from './plan';
import { isBlocked, problems } from './validate';
import type { ApiTimingLimits } from '@/lib/api/types';

/**
 * The desk's own arithmetic for a timing plan: what a draft does to the
 * traffic, which values the controller would refuse, and which fields moved.
 */

const LIMITS: ApiTimingLimits = {
  thru: { min: 7, max: 120 },
  left: { min: 5, max: 60 },
  yellow: { min: 3, max: 6 },
  allred: { min: 1, max: 4 },
  range: { min: 5, max: 60 },
};

const plan = (greens: number[], extra?: Partial<{ yellow: number; allred: number }>) => ({
  yellow: extra?.yellow ?? 3,
  allred: extra?.allred ?? 2,
  greens,
  minGreens: greens.map(() => 5),
  maxGreens: greens.map(() => 60),
});

/** One movement per phase, all in two lanes: a plain four-phase junction. */
const moves = (flows: number[]) => flows.map((flow) => [{ leg: 0, flow, lanes: 2 }]);

describe('the cycle', () => {
  it('is every green with its yellow and all-red', () => {
    expect(cycleLength(plan([20, 30]))).toBe(20 + 3 + 2 + 30 + 3 + 2);
  });
});

describe('the estimate', () => {
  it('gives a longer green a lower load', () => {
    const short = estimate(plan([20, 20]), moves([600, 600]));
    const long = estimate(plan([40, 20]), moves([600, 600]));
    expect(long.phases[0].load).toBeLessThan(short.phases[0].load);
    expect(long.phases[1].load).toBeGreaterThan(short.phases[1].load);
  });

  it('reports a phase with no room for its traffic as over capacity', () => {
    const result = estimate(plan([10, 10]), moves([3000, 100]));
    expect(result.phases[0].load).toBeGreaterThanOrEqual(1);
    expect(result.wait).toBe(Infinity);
    expect(waitText(result.wait)).toEqual({ kind: 'over' });
  });

  it('says near capacity rather than a figure past three minutes', () => {
    expect(waitText(181)).toEqual({ kind: 'near' });
    expect(waitText(42.4)).toEqual({ kind: 'seconds', seconds: 42 });
  });

  it('compares two plans', () => {
    expect(waitDelta(40, 40)).toEqual({ kind: 'same' });
    expect(waitDelta(40, 30)).toEqual({ kind: 'percent', percent: -25 });
    expect(waitDelta(40, Infinity)).toEqual({ kind: 'near' });
    expect(waitDelta(Infinity, 40)).toEqual({ kind: 'within' });
    expect(waitDelta(200, 300)).toEqual({ kind: 'same' });
    expect(figureDelta(60, 75)).toEqual({ kind: 'percent', percent: 25 });
  });
});

describe('the fields of a plan', () => {
  it('names every field once', () => {
    expect(fieldKeys(2)).toEqual([
      'g.0',
      'g.1',
      'yellow',
      'allred',
      'lo.0',
      'hi.0',
      'lo.1',
      'hi.1',
    ]);
  });

  it('reads and writes one field without touching the plan it was given', () => {
    const before = plan([20, 30]);
    const after = writeField(before, 'g.1', 45);
    expect(readField(after, 'g.1')).toBe(45);
    expect(readField(after, 'g.0')).toBe(20);
    expect(before.greens).toEqual([20, 30]);
  });

  it('lists only the fields that moved', () => {
    const base = plan([20, 30]);
    const draft = writeField(writeField(base, 'g.0', 25), 'hi.1', 50);
    expect(changedFields(base, draft)).toEqual(['g.0', 'hi.1']);
  });

  it('builds the request the API takes, naming every phase', () => {
    expect(toPatch(plan([20, 30]))).toEqual({
      yellow: 3,
      allred: 2,
      phases: [
        { idx: 0, green: 20, minGreen: 5, maxGreen: 60 },
        { idx: 1, green: 30, minGreen: 5, maxGreen: 60 },
      ],
    });
  });

  it('reads a stored plan back in phase order', () => {
    const stored = valuesFromApi({
      yellow: 4,
      allred: 2,
      phases: [
        { idx: 1, green: 30, minGreen: 6, maxGreen: 40 },
        { idx: 0, green: 20, minGreen: 5, maxGreen: 60 },
      ],
    });
    expect(stored.greens).toEqual([20, 30]);
    expect(stored.maxGreens).toEqual([60, 40]);
  });
});

describe('what is wrong with a draft', () => {
  const input = (
    draft: ReturnType<typeof plan>,
    ai: Array<{ min: number; max: number } | null> = []
  ) => ({
    plan: draft,
    limits: LIMITS,
    kinds: ['thru', 'left'] as Array<'thru' | 'left'>,
    rightTurnOnly: [false, true],
    ai,
  });

  it('refuses a value under the limit for its kind', () => {
    const found = problems(input(plan([6, 20])));
    expect(found).toContainEqual({
      field: 'g.0',
      severity: 'bad',
      code: 'tooShort',
      kind: 'green',
      idx: 0,
      seconds: 7,
    });
    expect(isBlocked(found)).toBe(true);
  });

  it('calls a clearance under its minimum a safety minimum', () => {
    const found = problems(input(plan([20, 20], { yellow: 2 })));
    expect(found).toContainEqual(
      expect.objectContaining({
        field: 'yellow',
        severity: 'bad',
        code: 'tooShortSafety',
        seconds: 3,
      })
    );
  });

  it('refuses a range whose longest is not above its shortest', () => {
    const draft = { ...plan([20, 20]), maxGreens: [60, 5] };
    const found = problems(input(draft));
    expect(found).toContainEqual(
      expect.objectContaining({ field: 'hi.1', severity: 'bad', code: 'longestNotAboveShortest' })
    );
  });

  it('warns when a new limit would cut the range the AI uses', () => {
    const draft = { ...plan([20, 20]), maxGreens: [30, 60] };
    const found = problems(input(draft, [{ min: 6, max: 35 }, null]));
    expect(found).toContainEqual(
      expect.objectContaining({
        field: 'ai.0',
        severity: 'warn',
        code: 'aiPulledInside',
        from: 6,
        to: 35,
      })
    );
    expect(isBlocked(found)).toBe(false);
  });

  it('warns about a short green where pedestrians cross, but not on a right turn', () => {
    const found = problems(input(plan([9, 6])));
    expect(found).toContainEqual(
      expect.objectContaining({ field: 'g.0', severity: 'warn', code: 'shortForPedestrians' })
    );
    expect(found.some((problem) => problem.field === 'g.1')).toBe(false);
  });

  it('warns about a long cycle, with the longest wait a driver faces', () => {
    const found = problems(input(plan([100, 60])));
    expect(found).toContainEqual(
      expect.objectContaining({ field: 'cycle', severity: 'warn', code: 'longCycle', seconds: 170 })
    );
    expect(found.find((problem) => problem.code === 'longCycle')?.wait).toBe(110);
  });

  it('refuses a field that is not a number', () => {
    const found = problems(input(plan([Number.NaN, 20])));
    expect(found).toContainEqual(
      expect.objectContaining({ field: 'g.0', severity: 'bad', code: 'notANumber' })
    );
  });
});
