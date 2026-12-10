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
 */

export interface MetricSpec {
  key: 'avgWait' | 'p95Queue' | 'peakQueue' | 'maxWait' | 'throughput';
  label: string;
  unit: 's' | 'veh' | '/min';
  /** Which direction is better for this metric. */
  good: 'up' | 'down';
}

export const METRICS: readonly MetricSpec[] = [
  { key: 'avgWait', label: 'Avg wait', unit: 's', good: 'down' },
  { key: 'p95Queue', label: 'P95 queue', unit: 'veh', good: 'down' },
  { key: 'peakQueue', label: 'Peak queue', unit: 'veh', good: 'down' },
  { key: 'maxWait', label: 'Longest wait', unit: 's', good: 'down' },
  { key: 'throughput', label: 'Throughput', unit: '/min', good: 'up' },
];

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

function label(mode: ApiExperimentMode): string {
  return mode === 'actuated' ? 'Adaptive' : mode.charAt(0).toUpperCase() + mode.slice(1);
}

/** "Adaptive wins on 4 of 5 metrics…" */
export function verdict(
  experiment: Pick<ApiExperiment, 'duration_s' | 'seed'>,
  baseline: ApiExperimentRun,
  candidate: ApiExperimentRun
): { wins: number; total: number; text: string } {
  const comparisons = compareRuns(baseline, candidate);
  const wins = comparisons.filter((c) => c.better && c.change !== 0).length;
  const deltaServed = candidate.served - baseline.served;
  const wait = comparisons.find((c) => c.metric.key === 'avgWait')!;
  const p95 = comparisons.find((c) => c.metric.key === 'p95Queue')!;

  const text =
    `${label(candidate.mode)} wins on ${wins} of ${comparisons.length} metrics. ` +
    `Average wait ${wait.baseline.toFixed(2)} s → ${wait.candidate.toFixed(2)} s and ` +
    `P95 queue ${p95.baseline} → ${p95.candidate} vehicles, serving ` +
    `${deltaServed >= 0 ? `${deltaServed} more` : `${-deltaServed} fewer`} vehicles in ` +
    `${experiment.duration_s / 60} min. Both modes saw identical arrivals (seed ${experiment.seed}).`;

  return { wins, total: comparisons.length, text };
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
export function seriesLabel(t: number): string {
  const minutes = Math.floor(t / 60);
  const seconds = Math.round(t % 60);
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
