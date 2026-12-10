import { describe, expect, it } from 'vitest';
import { csvCell, csvRow, trendCsv } from './csv';
import type { ApiTrendPoint } from '@/lib/api/types';

describe('csvCell', () => {
  it('leaves a plain value alone', () => {
    expect(csvCell('T01')).toBe('T01');
    expect(csvCell(12.5)).toBe('12.5');
  });

  it('writes an empty field for null and undefined', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
  });

  it('quotes a value holding a comma, quote or newline', () => {
    expect(csvCell('Dhaka, Rajshahi')).toBe('"Dhaka, Rajshahi"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
  });
});

describe('csvRow', () => {
  it('joins the cells with commas', () => {
    expect(csvRow(['a', 1, null])).toBe('a,1,');
  });
});

describe('trendCsv', () => {
  const points: ApiTrendPoint[] = [
    {
      t: '2026-12-10T08:00:00.000Z',
      avgWait: 12.345,
      avgQueue: 9.7,
      peakQueue: 21,
      throughput: 2400,
      samples: 120,
    },
    {
      t: '2026-12-10T09:00:00.000Z',
      avgWait: 0,
      avgQueue: 0,
      peakQueue: 0,
      throughput: 0,
      samples: 0,
    },
  ];

  it('writes a header and one row per bucket', () => {
    const rows = trendCsv(points).trim().split('\n');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toBe(
      'recorded_at,samples,avg_wait_s,avg_queue_veh,throughput_veh_per_h,peak_queue_veh'
    );
  });

  it('carries every metric so the file stands on its own', () => {
    const rows = trendCsv(points).trim().split('\n');
    expect(rows[1]).toBe('2026-12-10T08:00:00.000Z,120,12.35,9.70,2400.00,21');
  });

  it('ends with a newline so a reader sees the last row', () => {
    expect(trendCsv(points).endsWith('\n')).toBe(true);
  });

  it('writes only the header for an empty series', () => {
    expect(trendCsv([])).toBe(
      'recorded_at,samples,avg_wait_s,avg_queue_veh,throughput_veh_per_h,peak_queue_veh\n'
    );
  });
});
