import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import {
  METRICS,
  baselineRun,
  candidateRuns,
  compareRuns,
  hasSeries,
  offlineAiRuns,
  score,
  seriesLabel,
  verdict,
  winnerBadge,
  type TranslateFn,
} from './experimentCompare';
import type { ApiExperimentRun } from '@/lib/api/types';
import en from '@/messages/en.json';

/** The real English messages, so the wording is asserted as the console shows it. */
const t = createTranslator({
  locale: 'en',
  messages: { experiments: en.experiments },
  namespace: 'experiments',
}) as unknown as TranslateFn;

function run(overrides: Partial<ApiExperimentRun> = {}): ApiExperimentRun {
  return {
    id: '1',
    mode: 'fixed',
    served: 440,
    avgWait: 61.01,
    p95Queue: 263,
    peakQueue: 284,
    throughput: 29.33,
    maxWait: 125.4,
    series: [
      { t: 0, queue: 0, served: 0 },
      { t: 15, queue: 8, served: 1 },
    ],
    ...overrides,
  };
}

const fixed = run();
const adaptive = run({
  id: '2',
  mode: 'actuated',
  served: 522,
  avgWait: 41.35,
  p95Queue: 186,
  peakQueue: 194,
  throughput: 34.8,
  maxWait: 201.1,
});

describe('picking the two sides of a comparison', () => {
  it('uses fixed as the baseline when it is there', () => {
    expect(baselineRun([adaptive, fixed])?.mode).toBe('fixed');
    expect(candidateRuns([adaptive, fixed]).map((r) => r.mode)).toEqual(['actuated']);
  });

  it('falls back to the first run when there is no fixed mode', () => {
    const manual = run({ mode: 'manual' });
    expect(baselineRun([adaptive, manual])?.mode).toBe('actuated');
  });

  it('compares every other mode against the baseline', () => {
    const manual = run({ id: '3', mode: 'manual' });
    expect(candidateRuns([fixed, adaptive, manual]).map((r) => r.mode)).toEqual([
      'actuated',
      'manual',
    ]);
  });
});

describe('comparing two runs', () => {
  it('reports the change and whether it is an improvement', () => {
    const comparisons = compareRuns(fixed, adaptive);
    const wait = comparisons.find((c) => c.metric.key === 'avgWait')!;
    expect(wait.change).toBeCloseTo(-32.2, 1);
    expect(wait.better).toBe(true);

    const longest = comparisons.find((c) => c.metric.key === 'maxWait')!;
    expect(longest.change).toBeGreaterThan(0);
    expect(longest.better).toBe(false);
  });

  it('treats a higher throughput as better', () => {
    const throughput = compareRuns(fixed, adaptive).find((c) => c.metric.key === 'throughput')!;
    expect(throughput.better).toBe(true);
  });

  it('counts a tie as not worse', () => {
    const same = run({ mode: 'actuated' });
    expect(compareRuns(fixed, same).every((c) => c.better)).toBe(true);
  });
});

describe('the scorecard', () => {
  it('gives the better mode 100 on every metric', () => {
    const scores = METRICS.map((m) => score(m, fixed[m.key], adaptive[m.key]));
    // Avg wait, P95, peak: adaptive is better. Longest wait: fixed is better.
    // Throughput: adaptive is better.
    expect(scores).toEqual([100, 100, 100, 62, 100]);
  });

  it('never divides by zero', () => {
    for (const metric of METRICS) {
      expect(Number.isFinite(score(metric, 0, 0))).toBe(true);
    }
    expect(score(METRICS[0], 0, 0)).toBe(0);
  });
});

describe('the verdict', () => {
  it('counts the metrics the candidate wins', () => {
    const result = verdict({ duration_s: 900, seed: '7101' }, fixed, adaptive, t);
    expect(result.wins).toBe(4);
    expect(result.total).toBe(5);
    expect(result.head).toBe('Adaptive wins on 4 of 5 metrics.');
    expect(result.body).toContain('Average wait 61.01 → 41.35 s');
    expect(result.body).toContain('P95 queue 263 → 186 vehicles');
    expect(result.body).toContain('serving 82 more vehicles in 15 min');
    expect(result.body).toContain('seed 7101');
  });

  it('says fewer when the candidate served less', () => {
    const worse = run({ mode: 'actuated', served: 400 });
    expect(verdict({ duration_s: 900, seed: '1' }, fixed, worse, t).body).toContain(
      'serving 40 fewer vehicles'
    );
  });
});

describe('the list badge', () => {
  it('names the mode that won on average wait', () => {
    expect(winnerBadge({ runs: [fixed, adaptive] })).toEqual({
      mode: 'actuated',
      change: expect.any(Number),
    });
    const losing = run({ mode: 'actuated', avgWait: 90 });
    expect(winnerBadge({ runs: [fixed, losing] })?.mode).toBe('fixed');
  });

  it('shows nothing without a fixed and an actuated run', () => {
    expect(winnerBadge({ runs: [fixed] })).toBeNull();
    expect(winnerBadge({ runs: [] })).toBeNull();
  });

  it('shows nothing when there is no baseline to compare with', () => {
    expect(winnerBadge({ runs: [run({ avgWait: 0 }), adaptive] })).toBeNull();
  });
});

describe('stored runs', () => {
  it('knows when a run predates the recorded series', () => {
    expect(hasSeries([fixed, adaptive])).toBe(true);
    expect(hasSeries([run({ series: null })])).toBe(false);
    expect(hasSeries([])).toBe(false);
  });

  it('finds runs stored with ai mode before it was refused', () => {
    const ai = run({ mode: 'ai' });
    expect(offlineAiRuns([fixed, ai]).map((r) => r.mode)).toEqual(['ai']);
    expect(offlineAiRuns([fixed, adaptive])).toEqual([]);
  });
});

describe('seriesLabel', () => {
  it('labels a point as minutes and seconds', () => {
    expect(seriesLabel(0, t)).toBe('0:00');
    expect(seriesLabel(15, t)).toBe('0:15');
    expect(seriesLabel(900, t)).toBe('15:00');
  });
});
