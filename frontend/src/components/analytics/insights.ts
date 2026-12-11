import { fmtHour } from '@/lib/format';
import type {
  ApiAlertsByHour,
  ApiJunctionStat,
  ApiModeWait,
  ApiRelease,
  ApiTrendPoint,
} from '@/lib/api/types';
import type { NumberFn, TranslateFn } from './experimentCompare';

/**
 * The Insights panel is generated from the data already fetched for the page.
 * Every card states what it compared, and a card whose data is not there is
 * left out rather than shown with a fabricated number.
 *
 * No display text lives here: the page hands in its `useTranslations` and
 * `useFormatter` functions, so the same derivation reads in whichever locale
 * the console is in and the wording stays in the message files.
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

/** One decimal place, the way a wait is read. */
const ONE_DP = { minimumFractionDigits: 1, maximumFractionDigits: 1 } as const;
/** A share or a change, drawn the way the locale writes a percentage. */
const PERCENT = { style: 'percent', maximumFractionDigits: 0 } as const;

/**
 * The rules the backend can raise, and the key that names each one. A rule
 * this does not know keeps its raw id: an identifier still reads as an
 * identifier, where its words would read as English.
 */
const RULE_KEY: Record<string, string> = {
  detector_fault: 'ruleNames.detector_fault',
  comms_loss: 'ruleNames.comms_loss',
  long_wait: 'ruleNames.long_wait',
  queue_overflow: 'ruleNames.queue_overflow',
  battery_power: 'ruleNames.battery_power',
  phase_drift: 'ruleNames.phase_drift',
  ai_fallback: 'ruleNames.ai_fallback',
};

function ruleName(rule: string, t: TranslateFn): string {
  const key = RULE_KEY[rule];
  return key ? t(key) : rule;
}

function mean(values: number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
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
function releaseInsight(input: InsightsInput, t: TranslateFn, format: NumberFn): Insight | null {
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
    head: t(change < 0 ? 'insights.release.headFell' : 'insights.release.headRose', {
      change: format(Math.abs(change) / 100, PERCENT),
      release: release.label,
    }),
    body: t('insights.release.body', {
      from: format(from, ONE_DP),
      to: format(to, ONE_DP),
      before: span(firstHalf),
      after: span(secondHalf),
      buckets: t(
        bucketMinutes === 60 ? 'insights.release.bucketsHour' : 'insights.release.bucketsMinutes',
        { count: size, minutes: bucketMinutes }
      ),
      at: fmtHour(release.at),
    }),
  };
}

function worstJunctionInsight(
  input: InsightsInput,
  t: TranslateFn,
  format: NumberFn
): Insight | null {
  const { junctions, selectedJunctionId } = input;
  if (junctions.length === 0) return null;

  const worst = [...junctions].sort(
    (a, b) => b.p95Queue - a.p95Queue || b.peakQueue - a.peakQueue
  )[0];
  const slowest = [...junctions].sort((a, b) => b.avgWait - a.avgWait)[0];

  return {
    tone: 'bad',
    head: t('insights.worstJunction.head', { code: worst.code }),
    body: t('insights.worstJunction.body', {
      p95: Math.round(worst.p95Queue),
      peak: worst.peakQueue,
      second:
        slowest.junctionId === worst.junctionId
          ? t('insights.worstJunction.alsoHighestWait')
          : t('insights.worstJunction.highestWaitElsewhere', {
              code: slowest.code,
              wait: format(slowest.avgWait, ONE_DP),
            }),
    }),
    junctionId: worst.junctionId === selectedJunctionId ? undefined : worst.junctionId,
  };
}

function dominantRuleInsight(
  input: InsightsInput,
  t: TranslateFn,
  format: NumberFn
): Insight | null {
  const { alerts } = input;
  if (alerts.total === 0 || alerts.rules.length === 0) return null;

  const totals = alerts.rules
    .map((rule) => ({ rule: rule.rule, count: rule.counts.reduce((sum, n) => sum + n, 0) }))
    .sort((a, b) => b.count - a.count);
  const top = totals[0];
  if (top.count === 0) return null;

  const share = Math.round((top.count / alerts.total) * 100);
  const others = totals.slice(1, 3).filter((other) => other.count > 0);

  return {
    tone: 'warn',
    head: t('insights.dominantRule.head', {
      rule: ruleName(top.rule, t),
      share: format(share / 100, PERCENT),
    }),
    body: t('insights.dominantRule.body', {
      count: top.count,
      total: alerts.total,
      next:
        others.length === 0
          ? ''
          : others.length === 1
            ? t('insights.dominantRule.nextOne', {
                rule: ruleName(others[0].rule, t),
                count: others[0].count,
              })
            : t('insights.dominantRule.nextTwo', {
                firstRule: ruleName(others[0].rule, t),
                firstCount: others[0].count,
                secondRule: ruleName(others[1].rule, t),
                secondCount: others[1].count,
              }),
    }),
  };
}

function adaptiveVsFixedInsight(
  input: InsightsInput,
  t: TranslateFn,
  format: NumberFn
): Insight | null {
  const adaptive = input.modeWait.find((m) => m.mode === 'actuated');
  const fixed = input.modeWait.find((m) => m.mode === 'fixed');
  if (!adaptive || !fixed || adaptive.samples === 0 || fixed.samples === 0) return null;
  if (adaptive.p50 === 0 && fixed.p50 === 0) return null;

  const better = adaptive.p50 < fixed.p50 ? 'adaptive' : fixed.p50 < adaptive.p50 ? 'fixed' : 'tie';

  return {
    tone: better === 'adaptive' ? 'info' : better === 'fixed' ? 'warn' : 'info',
    head: t(
      better === 'adaptive'
        ? 'insights.modeWait.headAdaptive'
        : better === 'fixed'
          ? 'insights.modeWait.headFixed'
          : 'insights.modeWait.headTie'
    ),
    body: t('insights.modeWait.body', {
      adaptive: format(adaptive.p50, ONE_DP),
      fixed: format(fixed.p50, ONE_DP),
      adaptiveSamples: adaptive.samples,
      fixedSamples: fixed.samples,
      p90: format(adaptive.p90, ONE_DP),
    }),
  };
}

/** At most four cards, in the order the demo shows them. */
export function buildInsights(input: InsightsInput, t: TranslateFn, format: NumberFn): Insight[] {
  return [
    releaseInsight(input, t, format),
    worstJunctionInsight(input, t, format),
    dominantRuleInsight(input, t, format),
    adaptiveVsFixedInsight(input, t, format),
  ].filter((insight): insight is Insight => insight !== null);
}
