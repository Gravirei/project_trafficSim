import { describe, expect, it } from 'vitest';
import { fmtDay, fmtHour, fmtTime, fromLocalInput, num, pct, toLocalInput } from './format';

/**
 * Every timestamp on a chart is rendered in the network's local time. If that
 * ever falls back to the browser's zone, an axis silently stops agreeing with
 * the console clock.
 */
describe('time formatters', () => {
  // 09:42:18 UTC is 15:42:18 in Dhaka (UTC+6).
  const instant = '2026-12-10T09:42:18.000Z';

  it('formats the hour in Asia/Dhaka', () => {
    expect(fmtHour(instant)).toBe('15:42');
  });

  it('formats the day in Asia/Dhaka', () => {
    expect(fmtDay(instant)).toBe('10 Dec');
  });

  it('formats a full instant in Asia/Dhaka', () => {
    expect(fmtTime(instant)).toBe('10 Dec, 15:42:18');
  });

  it('rolls over to the next Dhaka day rather than the UTC one', () => {
    expect(fmtDay('2026-12-09T18:30:00.000Z')).toBe('10 Dec');
  });
});

describe('datetime-local round trip', () => {
  it('reads a wall-clock value as Dhaka time', () => {
    expect(fromLocalInput('2026-12-10T15:42')).toBe('2026-12-10T09:42:00.000Z');
  });

  it('writes an instant back as Dhaka wall-clock time', () => {
    expect(toLocalInput('2026-12-10T09:42:00.000Z')).toBe('2026-12-10T15:42');
  });

  it('survives a round trip', () => {
    const value = '2026-12-10T09:42:00.000Z';
    expect(fromLocalInput(toLocalInput(value))).toBe(value);
  });
});

describe('number helpers', () => {
  it('groups thousands', () => {
    expect(num(24858)).toBe('24,858');
  });

  it('reports percentage change from a baseline', () => {
    expect(pct(8, 10)).toBeCloseTo(-20);
    expect(pct(12, 10)).toBeCloseTo(20);
  });

  it('has no change to report without a baseline', () => {
    expect(pct(8, 0)).toBe(0);
  });
});
