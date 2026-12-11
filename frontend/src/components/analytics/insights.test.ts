import { createFormatter, createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { buildInsights, type InsightsInput } from './insights';
import type { NumberFn, TranslateFn } from './experimentCompare';
import type { ApiTrendPoint } from '@/lib/api/types';
import en from '@/messages/en.json';

/** The real English messages, so the wording is asserted as the console shows it. */
const t = createTranslator({
  locale: 'en',
  messages: { analytics: en.analytics },
  namespace: 'analytics',
}) as unknown as TranslateFn;

/** The same number formatter the page hands in. */
const format: NumberFn = createFormatter({ locale: 'en' }).number;

function point(t: string, avgWait: number): ApiTrendPoint {
  return { t, avgWait, avgQueue: 5, peakQueue: 10, throughput: 100, samples: 10 };
}

function input(overrides: Partial<InsightsInput> = {}): InsightsInput {
  return {
    points: [],
    bucketMinutes: 60,
    junctions: [],
    alerts: { hours: [], rules: [], total: 0 },
    modeWait: [],
    releases: [],
    restarts: [],
    selectedJunctionId: null,
    ...overrides,
  };
}

const RELEASE = { at: '2026-12-10T07:15:36Z', label: 'Adaptive cyclic control deployed' };

describe('the release card', () => {
  const points = [
    point('2026-12-10T05:00:00.000Z', 100),
    point('2026-12-10T06:00:00.000Z', 100),
    point('2026-12-10T07:00:00.000Z', 100),
    point('2026-12-10T08:00:00.000Z', 10),
    point('2026-12-10T09:00:00.000Z', 10),
    point('2026-12-10T10:00:00.000Z', 10),
  ];

  it('compares equal stretches either side of the release', () => {
    const [card] = buildInsights(input({ points, releases: [RELEASE] }), t, format);

    expect(card.tone).toBe('good');
    // The release label is the backend's own name, inserted as it is.
    expect(card.head).toBe('Wait fell 90% after Adaptive cyclic control deployed');
    expect(card.body).toContain('100.0 s → 10.0 s');
    // The 07:00 bucket straddles the 07:15 release, so it is left out and the
    // comparison is two buckets either side rather than three.
    expect(card.body).toContain('11:00–13:00');
    expect(card.body).toContain('14:00–16:00');
    expect(card.body).toContain('2 restart-free hour buckets');
  });

  it('says the wait rose when it did', () => {
    const rising = points.map((p, i) => ({ ...p, avgWait: i < 3 ? 10 : 100 }));
    const [card] = buildInsights(input({ points: rising, releases: [RELEASE] }), t, format);
    expect(card.tone).toBe('bad');
    expect(card.head).toMatch(/^Wait rose/);
  });

  it('is left out when no release falls in the window', () => {
    expect(buildInsights(input({ points }), t, format)).toEqual([]);
  });

  it('is left out when every bucket before the release is unusable', () => {
    const restarts = [
      '2026-12-10T05:30:00.000Z',
      '2026-12-10T06:30:00.000Z',
      '2026-12-10T07:05:00.000Z',
    ];
    expect(buildInsights(input({ points, releases: [RELEASE], restarts }), t, format)).toEqual([]);
  });

  it('skips a bucket a restart landed in', () => {
    const restarts = ['2026-12-10T06:30:00.000Z'];
    const [card] = buildInsights(input({ points, releases: [RELEASE], restarts }), t, format);
    // The 06:00 bucket holds the restart, so only 05:00 is usable before the
    // release and the comparison shrinks to one bucket either side.
    expect(card.body).toContain('1 restart-free hour bucket ');
    expect(card.body).toContain('11:00–12:00');
  });

  it('is left out when the baseline wait is zero', () => {
    const zeroed = points.map((p) => ({ ...p, avgWait: 0 }));
    expect(buildInsights(input({ points: zeroed, releases: [RELEASE] }), t, format)).toEqual([]);
  });

  it('is left out when there is nothing to call a change', () => {
    const flat = points.map((p) => ({ ...p, avgWait: 50 }));
    expect(buildInsights(input({ points: flat, releases: [RELEASE] }), t, format)).toEqual([]);
  });

  it('never produces NaN', () => {
    const cards = buildInsights(input({ points, releases: [RELEASE] }), t, format);
    expect(JSON.stringify(cards)).not.toMatch(/NaN|Infinity|undefined/);
  });
});

describe('the worst junction card', () => {
  const junctions = [
    {
      junctionId: 'a',
      code: 'T01',
      name: 'A',
      avgWait: 40,
      avgQueue: 2,
      p95Queue: 8,
      peakQueue: 9,
      samples: 10,
    },
    {
      junctionId: 'b',
      code: 'T02',
      name: 'B',
      avgWait: 5,
      avgQueue: 6,
      p95Queue: 27,
      peakQueue: 30,
      samples: 10,
    },
  ];

  it('names the junction with the longest queues and offers to focus it', () => {
    const [card] = buildInsights(input({ junctions }), t, format);
    expect(card.head).toBe('T02 has the longest queues');
    expect(card.body).toContain('P95 queue 27 vehicles, peak 30');
    expect(card.body).toContain('Highest wait is at T01 (40.0 s)');
    expect(card.junctionId).toBe('b');
  });

  it('says so when the same junction has both', () => {
    const both = junctions.map((j) => (j.junctionId === 'b' ? { ...j, avgWait: 60 } : j));
    const [card] = buildInsights(input({ junctions: both }), t, format);
    expect(card.body).toContain('It also has the highest wait.');
  });

  it('offers no focus action when that junction is already selected', () => {
    const [card] = buildInsights(input({ junctions, selectedJunctionId: 'b' }), t, format);
    expect(card.junctionId).toBeUndefined();
  });

  it('is left out with no junctions', () => {
    expect(buildInsights(input(), t, format)).toEqual([]);
  });
});

describe('the dominant alert rule card', () => {
  it('reports the rule and its share', () => {
    const [card] = buildInsights(
      input({
        alerts: {
          hours: ['2026-12-10T08:00:00.000Z'],
          rules: [
            { rule: 'detector_fault', counts: [8] },
            { rule: 'long_wait', counts: [2] },
          ],
          total: 10,
        },
      }),
      t,
      format
    );
    expect(card.head).toBe('Detector fault is 80% of alerts');
    expect(card.body).toContain('8 of 10 alerts');
    expect(card.body).toContain('Long wait (2)');
  });

  it('is left out when no alert was opened', () => {
    expect(buildInsights(input({ alerts: { hours: [], rules: [], total: 0 } }), t, format)).toEqual(
      []
    );
  });

  it('is left out when every rule reports zero', () => {
    const alerts = { hours: ['x'], rules: [{ rule: 'long_wait', counts: [0] }], total: 0 };
    expect(buildInsights(input({ alerts }), t, format)).toEqual([]);
  });
});

describe('the adaptive versus fixed card', () => {
  const modeWait = [
    {
      mode: 'actuated',
      samples: 100,
      windowedSamples: 100,
      legacySamples: 0,
      p10: 1,
      p25: 5,
      p50: 17,
      p75: 30,
      p90: 179,
    },
    {
      mode: 'fixed',
      samples: 50,
      windowedSamples: 50,
      legacySamples: 0,
      p10: 10,
      p25: 30,
      p50: 65,
      p75: 70,
      p90: 88,
    },
  ];

  it('says which mode has the lower median wait', () => {
    const [card] = buildInsights(input({ modeWait }), t, format);
    expect(card.tone).toBe('info');
    expect(card.head).toBe('Adaptive beats fixed timing on median wait');
    expect(card.body).toContain('Median 17.0 s adaptive vs 65.0 s fixed');
    expect(card.body).toContain('p90 179.0 s');
  });

  it('says so when fixed wins', () => {
    const swapped = modeWait.map((m) =>
      m.mode === 'actuated' ? { ...m, p50: 80 } : { ...m, p50: 20 }
    );
    const [card] = buildInsights(input({ modeWait: swapped }), t, format);
    expect(card.tone).toBe('warn');
    expect(card.head).toBe('Fixed timing beats adaptive on median wait');
  });

  it('calls a tie a tie', () => {
    const tied = modeWait.map((m) => ({ ...m, p50: 30 }));
    const [card] = buildInsights(input({ modeWait: tied }), t, format);
    expect(card.head).toBe('Adaptive and fixed timing tie on median wait');
  });

  it('is left out when a mode was never observed', () => {
    expect(buildInsights(input({ modeWait: [modeWait[0]] }), t, format)).toEqual([]);
  });

  it('is left out when a mode has no samples', () => {
    const empty = [{ ...modeWait[0], samples: 0 }, modeWait[1]];
    expect(buildInsights(input({ modeWait: empty }), t, format)).toEqual([]);
  });
});

describe('the panel as a whole', () => {
  it('shows at most four cards', () => {
    const points = [
      point('2026-12-10T05:00:00.000Z', 100),
      point('2026-12-10T06:00:00.000Z', 100),
      point('2026-12-10T08:00:00.000Z', 10),
      point('2026-12-10T09:00:00.000Z', 10),
    ];
    const cards = buildInsights(
      input({
        points,
        releases: [RELEASE],
        junctions: [
          {
            junctionId: 'b',
            code: 'T02',
            name: 'B',
            avgWait: 40,
            avgQueue: 6,
            p95Queue: 27,
            peakQueue: 30,
            samples: 10,
          },
        ],
        alerts: { hours: ['h'], rules: [{ rule: 'long_wait', counts: [3] }], total: 3 },
        modeWait: [
          {
            mode: 'actuated',
            samples: 10,
            windowedSamples: 10,
            legacySamples: 0,
            p10: 1,
            p25: 5,
            p50: 17,
            p75: 30,
            p90: 90,
          },
          {
            mode: 'fixed',
            samples: 10,
            windowedSamples: 10,
            legacySamples: 0,
            p10: 1,
            p25: 5,
            p50: 65,
            p75: 70,
            p90: 88,
          },
        ],
      }),
      t,
      format
    );

    expect(cards).toHaveLength(4);
    expect(cards.map((c) => c.tone)).toEqual(['good', 'bad', 'warn', 'info']);
  });

  it('shows nothing at all rather than a card built from empty data', () => {
    expect(buildInsights(input(), t, format)).toEqual([]);
  });
});
