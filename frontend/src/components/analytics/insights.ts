import { fmtHour } from '@/lib/format';
import type {
  ApiAlertsByHour,
  ApiJunctionStat,
  ApiModeWait,
  ApiRelease,
  ApiTrendPoint,
} from '@/lib/api/types';

/**
 * The Insights panel is generated from the data already fetched for the page.
 * Every card states what it compared, and a card whose data is not there is
 * left out rather than shown with a fabricated number.
 */

export type InsightTone = 'good' | 'bad' | 'warn' | 'info';

export interface Insight {
  tone: InsightTone;
  head: string;
  body: string;
  /** Set when the card is about one junction, so it can focus it. */
  junctionId?: string;
}

export interface InsightsInput {
  points: ApiTrendPoint[];
  bucketMinutes: number;
  junctions: ApiJunctionStat[];
  alerts: ApiAlertsByHour;
  modeWait: ApiModeWait[];
  releases: ApiRelease[];
  restarts: string[];
  selectedJunctionId: string | null;
}

function mean(values: number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function round1(value: number): string {
  return value.toFixed(1);
}

/** A bucket holds no restart, so its wait is not a mixture of two runs. */
function restartFree(points: ApiTrendPoint[], index: number, bucketMs: number, restarts: number[]) {
  const start = Date.parse(points[index].t);
  return !restarts.some((at) => at >= start && at < start + bucketMs);
}

/**
 * Equal-length stretches either side of the latest release, skipping any
 * bucket a restart landed in: a restart resets the counters the wait is built
 * from, so a bucket holding one is not comparable with its neighbours.
 */
function releaseInsight(input: InsightsInput): Insight | null {
  const { points, bucketMinutes, releases, restarts } = input;
  if (points.length < 2 || releases.length === 0) return null;

  const release = releases
    .map((r) => ({ ...r, ms: Date.parse(r.at) }))
    .sort((a, b) => a.ms - b.ms)
    .at(-1)!;
  const bucketMs = bucketMinutes * 60_000;
  const restartTimes = restarts.map(Date.parse);

  const before: number[] = [];
  const after: number[] = [];
  for (let i = 0; i < points.length; i++) {
    if (!restartFree(points, i, bucketMs, restartTimes)) continue;
    const start = Date.parse(points[i].t);
    if (start + bucketMs <= release.ms) before.push(i);
    else if (start >= release.ms) after.push(i);
  }

  const size = Math.min(3, before.length, after.length);
  if (size < 1) return null;

  const firstHalf = before.slice(-size);
  const secondHalf = after.slice(0, size);
  const from = mean(firstHalf.map((i) => points[i].avgWait));
  const to = mean(secondHalf.map((i) => points[i].avgWait));
  if (!(from > 0)) return null;

  const change = ((to - from) / from) * 100;
  if (Math.abs(change) < 0.5) return null;

  const span = (indices: number[]) =>
    `${fmtHour(points[indices[0]].t)}–${fmtHour(
      points[Math.min(points.length - 1, indices[indices.length - 1] + 1)].t
    )}`;

  return {
    tone: change < 0 ? 'good' : 'bad',
    head: `Wait ${change < 0 ? 'fell' : 'rose'} ${Math.abs(Math.round(change))}% after ${release.label.toLowerCase()}`,
    body: `${round1(from)} s → ${round1(to)} s average wait, comparing ${span(firstHalf)} with ${span(secondHalf)} — ${size} restart-free ${
      bucketMinutes === 60 ? 'hour' : `${bucketMinutes}-minute`
    } bucket${size === 1 ? '' : 's'} either side of ${fmtHour(release.at)}.`,
  };
}

function worstJunctionInsight(input: InsightsInput): Insight | null {
  const { junctions, selectedJunctionId } = input;
  if (junctions.length === 0) return null;

  const worst = [...junctions].sort(
    (a, b) => b.p95Queue - a.p95Queue || b.peakQueue - a.peakQueue
  )[0];
  const slowest = [...junctions].sort((a, b) => b.avgWait - a.avgWait)[0];

  return {
    tone: 'bad',
    head: `${worst.code} has the longest queues`,
    body:
      `P95 queue ${Math.round(worst.p95Queue)} vehicles, peak ${worst.peakQueue}. ` +
      (slowest.junctionId === worst.junctionId
        ? 'It also has the highest wait.'
        : `Highest wait is at ${slowest.code} (${round1(slowest.avgWait)} s).`),
    junctionId: worst.junctionId === selectedJunctionId ? undefined : worst.junctionId,
  };
}

function dominantRuleInsight(input: InsightsInput): Insight | null {
  const { alerts } = input;
  if (alerts.total === 0 || alerts.rules.length === 0) return null;

  const totals = alerts.rules
    .map((rule) => ({ rule: rule.rule, count: rule.counts.reduce((sum, n) => sum + n, 0) }))
    .sort((a, b) => b.count - a.count);
  const top = totals[0];
  if (top.count === 0) return null;

  const share = Math.round((top.count / alerts.total) * 100);
  const others = totals.slice(1, 3).filter((t) => t.count > 0);

  return {
    tone: 'warn',
    head: `${top.rule.replace(/_/g, ' ')} is ${share}% of alerts`,
    body:
      `${top.count.toLocaleString('en-US')} of ${alerts.total.toLocaleString('en-US')} alerts in this window` +
      (others.length > 0
        ? `; next are ${others.map((o) => `${o.rule.replace(/_/g, ' ')} (${o.count.toLocaleString('en-US')})`).join(' and ')}.`
        : '.'),
  };
}

function adaptiveVsFixedInsight(input: InsightsInput): Insight | null {
  const adaptive = input.modeWait.find((m) => m.mode === 'actuated');
  const fixed = input.modeWait.find((m) => m.mode === 'fixed');
  if (!adaptive || !fixed || adaptive.samples === 0 || fixed.samples === 0) return null;
  if (adaptive.p50 === 0 && fixed.p50 === 0) return null;

  const better = adaptive.p50 < fixed.p50 ? 'adaptive' : fixed.p50 < adaptive.p50 ? 'fixed' : 'tie';
  const head =
    better === 'adaptive'
      ? 'Adaptive beats fixed timing on median wait'
      : better === 'fixed'
        ? 'Fixed timing beats adaptive on median wait'
        : 'Adaptive and fixed timing tie on median wait';

  return {
    tone: better === 'adaptive' ? 'info' : better === 'fixed' ? 'warn' : 'info',
    head,
    body:
      `Median ${round1(adaptive.p50)} s adaptive vs ${round1(fixed.p50)} s fixed ` +
      `(${adaptive.samples.toLocaleString('en-US')} and ${fixed.samples.toLocaleString('en-US')} samples). ` +
      `Adaptive's long tail reaches p90 ${round1(adaptive.p90)} s.`,
  };
}

/** At most four cards, in the order the demo shows them. */
export function buildInsights(input: InsightsInput): Insight[] {
  return [
    releaseInsight(input),
    worstJunctionInsight(input),
    dominantRuleInsight(input),
    adaptiveVsFixedInsight(input),
  ].filter((insight): insight is Insight => insight !== null);
}
