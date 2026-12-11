import { createFormatter, createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { expectedLoad, PRACTICAL_LIMIT } from './load';
import type { NumberFn, TranslateFn } from './experimentCompare';
import en from '@/messages/en.json';

/** The real English messages, so the wording is asserted as the console shows it. */
const t = createTranslator({
  locale: 'en',
  messages: { analytics: en.analytics },
  namespace: 'analytics',
}) as unknown as TranslateFn;

/** The same number formatter the page hands in. */
const format: NumberFn = createFormatter({ locale: 'en' }).number;

describe('expectedLoad', () => {
  it('sums the arrivals of every approach', () => {
    // 4 × 30 units of demand ÷ 150 is 0.8 vehicles a second.
    expect(expectedLoad([30, 30, 30, 30], t, format).arrivals).toBeCloseTo(0.8, 10);
  });

  it('loses capacity as approaches are added', () => {
    const three = expectedLoad([30, 30, 30], t, format).capacity;
    const four = expectedLoad([30, 30, 30, 30], t, format).capacity;
    const five = expectedLoad([30, 30, 30, 30, 30], t, format).capacity;
    expect(four).toBeLessThan(three);
    expect(five).toBeLessThan(four);
  });

  it('matches the formula the approved demo used', () => {
    // 0.8 × (1 − 4·7/90)
    expect(expectedLoad([30, 30, 30, 30], t, format).capacity).toBeCloseTo(0.8 * (1 - 28 / 90), 10);
  });

  it('calls a light demand within capacity', () => {
    const load = expectedLoad([12, 10, 12, 10], t, format);
    expect(load.band).toBe('ok');
    expect(load.load).toBeLessThan(PRACTICAL_LIMIT);
    expect(load.note).toContain('veh/h in total');
  });

  it('calls a demand near capacity near capacity', () => {
    // 80 units of demand across four approaches is 97% of what they can carry.
    const load = expectedLoad([20, 20, 20, 20], t, format);
    expect(load.band).toBe('near');
    expect(load.load).toBeGreaterThan(PRACTICAL_LIMIT);
    expect(load.load).toBeLessThan(1);
    expect(load.note).toContain('Near capacity');
  });

  it('calls a demand over capacity over capacity', () => {
    const load = expectedLoad([30, 30, 30, 30], t, format);
    expect(load.band).toBe('over');
    expect(load.load).toBeGreaterThan(1);
    expect(load.note).toContain('Over capacity');
  });

  it('reports zero load for no demand at all', () => {
    const load = expectedLoad([0, 0, 0, 0], t, format);
    expect(load.load).toBe(0);
    expect(load.band).toBe('ok');
  });

  it('never returns NaN', () => {
    for (const demand of [
      [0, 0, 0],
      [30, 30, 30, 30],
      [120, 120, 120, 120, 120],
    ]) {
      expect(Number.isFinite(expectedLoad(demand, t, format).load)).toBe(true);
    }
  });
});
