import type { NumberFormatOptions } from 'next-intl';
import { pct } from '@/lib/format';
import type {
  ApiExperiment,
  ApiExperimentMode,
  ApiExperimentRun,
  ApiExperimentSummary,
} from '@/lib/api/types';

/**
 * Everything the Experiments page derives from a stored comparison. Kept pure
 * so the verdict, the tiles and the scorecard can be unit tested without a
 * server.
 *
 * No display text lives here: the page hands in its `useTranslations`
 * function, so the same derivation reads in whichever locale the console is
 * in and the wording stays in the message files.
 */

/** A `useTranslations(...)` function, narrowed to what these modules need. */
export type TranslateFn = (key: string, values?: Record<string, string | number>) => string;

/** A `useFormatter().number` function, narrowed to what these modules need. */
export type NumberFn = (value: number, options?: NumberFormatOptions) => string;

export interface MetricSpec {
  key: 'avgWait' | 'p95Queue' | 'peakQueue' | 'maxWait' | 'throughput';
  labelKey: string;
  unit: 's' | 'veh' | '/min';
  unitKey: string;
  /** Which direction is better for this metric. */
  good: 'up' | 'down';
}

export const METRICS: readonly MetricSpec[] = [
  { key: 'avgWait', labelKey: 'metric.avgWait', unit: 's', unitKey: 'units.s', good: 'down' },
  {
    key: 'p95Queue',
    labelKey: 'metric.p95Queue',
    unit: 'veh',
    unitKey: 'units.veh',
    good: 'down',
  },
  {
    key: 'peakQueue',
    labelKey: 'metric.peakQueue',
    unit: 'veh',
    unitKey: 'units.veh',
    good: 'down',
  },
  { key: 'maxWait', labelKey: 'metric.maxWait', unit: 's', unitKey: 'units.s', good: 'down' },
  {
    key: 'throughput',
    labelKey: 'metric.throughput',
    unit: '/min',
    unitKey: 'units.perMin',
    good: 'up',
  },
];

/** The message key that names a control mode. */
export const MODE_KEY: Record<ApiExperimentMode, string> = {
  actuated: 'modeNames.actuated',
  ai: 'modeNames.ai',
  fixed: 'modeNames.fixed',
  manual: 'modeNames.manual',
};

/** Fixed timing is the baseline every other mode is measured against. */
export function baselineRun(runs: ApiExperimentRun[]): ApiExperimentRun | undefined {
  return runs.find((run) => run.mode === 'fixed') ?? runs[0];
}

/** The modes that can be compared against the baseline. */
export function candidateRuns(runs: ApiExperimentRun[]): ApiExperimentRun[] {
  const baseline = baselineRun(runs);
  return runs.filter((run) => run !== baseline);
}

/** Percentage change from the baseline to the candidate; positive is worse for a "down" metric. */
export function changePct(metric: MetricSpec, baseline: number, candidate: number): number {
  return pct(candidate, baseline);
}

/** Whether a change is an improvement for this metric. */
export function isImprovement(metric: MetricSpec, baseline: number, candidate: number): boolean {
  if (candidate === baseline) return true;
  return metric.good === 'down' ? candidate < baseline : candidate > baseline;
}

/** Each metric scaled so the better of the two modes scores 100. */
export function score(metric: MetricSpec, baseline: number, candidate: number): number {
  if (metric.good === 'down') {
    const best = Math.min(baseline, candidate);
    return Math.round((best / Math.max(candidate, 1e-6)) * 100);
  }
  const best = Math.max(baseline, candidate);
  return Math.round((candidate / Math.max(best, 1e-6)) * 100);
}

export interface Comparison {
  metric: MetricSpec;
  baseline: number;
  candidate: number;
  change: number;
  better: boolean;
}

export function compareRuns(baseline: ApiExperimentRun, candidate: ApiExperimentRun): Comparison[] {
  return METRICS.map((metric) => ({
    metric,
    baseline: baseline[metric.key],
    candidate: candidate[metric.key],
    change: changePct(metric, baseline[metric.key], candidate[metric.key]),
    better: isImprovement(metric, baseline[metric.key], candidate[metric.key]),
  }));
}

function label(mode: ApiExperimentMode, t: TranslateFn): string {
  return t(MODE_KEY[mode]);
}

/** "Adaptive wins on 4 of 5 metrics…" */
export function verdict(
  experiment: Pick<ApiExperiment, 'duration_s' | 'seed'>,
  baseline: ApiExperimentRun,
  candidate: ApiExperimentRun,
  t: TranslateFn
): { wins: number; total: number; head: string; body: string } {
  const comparisons = compareRuns(baseline, candidate);
  const wins = comparisons.filter((c) => c.better && c.change !== 0).length;
  const deltaServed = candidate.served - baseline.served;
  const wait = comparisons.find((c) => c.metric.key === 'avgWait')!;
  const p95 = comparisons.find((c) => c.metric.key === 'p95Queue')!;

  const head = t('verdict.wins', {
    mode: label(candidate.mode, t),
    wins,
    total: comparisons.length,
  });
  const body = t('verdict.body', {
    from: wait.baseline,
    to: wait.candidate,
    p95From: p95.baseline,
    p95To: p95.candidate,
    served: t(deltaServed >= 0 ? 'verdict.servedMore' : 'verdict.servedFewer', {
      count: Math.abs(deltaServed),
    }),
    minutes: experiment.duration_s / 60,
    seed: experiment.seed,
  });

  return { wins, total: comparisons.length, head, body };
}

/** The list badge: which mode won on average wait, and by how much. */
export function winnerBadge(
  experiment: Pick<ApiExperimentSummary, 'runs'>
): { mode: ApiExperimentMode; change: number } | null {
  const fixed = experiment.runs.find((run) => run.mode === 'fixed');
  const adaptive = experiment.runs.find((run) => run.mode === 'actuated');
  if (!fixed || !adaptive || fixed.avgWait <= 0) return null;
  const change = pct(adaptive.avgWait, fixed.avgWait);
  return { mode: change < 0 ? 'actuated' : 'fixed', change };
}

/** Whether a stored run predates the recorded time series. */
export function hasSeries(runs: ApiExperimentRun[]): boolean {
  return runs.length > 0 && runs.every((run) => run.series !== null && run.series.length > 0);
}

/** Runs stored before the AI mode was refused are still shown, with a note. */
export function offlineAiRuns(runs: ApiExperimentRun[]): ApiExperimentRun[] {
  return runs.filter((run) => run.mode === 'ai');
}

/** The label a series point gets on the time axis. */
export function seriesLabel(seconds: number, t: TranslateFn): string {
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return t('seriesLabel', { minutes, seconds: rest });
}
