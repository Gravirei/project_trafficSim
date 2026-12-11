import { text } from '../../i18n/text';
import { KEYS } from '../../i18n/keys/inbox';
import { median, quantile, round, type AlertSample, type Finding } from './types';

/**
 * Hardware alert rules flap: a detector reports a fault, the alert opens, the
 * detector recovers a few seconds later and the alert resolves — on every
 * junction, all day. The analyser turns that pattern into one incident and one
 * proposal for a debounce long enough to cover the noise.
 */

export interface FlappingInput {
  now: Date;
  windowMinutes: number;
  junctionCount: number;
  alerts: AlertSample[];
}

export interface FlappingFinding extends Finding {
  rule: string;
  junctionIds: string[];
  alertIds: string[];
  openCount: number;
  selfCleared: number;
  medianOpenSeconds: number;
  p95OpenSeconds: number;
  debounceSeconds: number;
}

/** A rule only counts as flapping if it clears itself this fast. */
const SELF_CLEAR_SECONDS = 120;
/** It has to be happening across the network, not at one cabinet. */
const MIN_JUNCTION_SHARE = 0.5;
/** Per-junction rates have to be alike, or it is a real fault at a few sites. */
const MAX_RATE_SPREAD = 1;
/** A debounce shorter than this would not survive one evaluation cycle. */
const MIN_DEBOUNCE_SECONDS = 60;

export function findFlappingRules(input: FlappingInput): FlappingFinding[] {
  if (input.junctionCount === 0) return [];

  const byRule = new Map<string, AlertSample[]>();
  for (const alert of input.alerts) {
    if (!byRule.has(alert.rule)) byRule.set(alert.rule, []);
    byRule.get(alert.rule)!.push(alert);
  }

  const findings: FlappingFinding[] = [];

  for (const [rule, alerts] of byRule) {
    const junctionIds = [...new Set(alerts.map((a) => a.junctionId))];
    if (junctionIds.length / input.junctionCount < MIN_JUNCTION_SHARE) continue;

    const durations = alerts
      .filter((a) => a.resolvedAt)
      .map((a) => (a.resolvedAt!.getTime() - a.openedAt.getTime()) / 1000)
      .sort((a, b) => a - b);
    if (durations.length === 0) continue;
    if (durations.reduce((sum, d) => sum + d, 0) / durations.length >= SELF_CLEAR_SECONDS) continue;

    // The rates have to be alike across junctions, or this is a handful of
    // genuinely faulty cabinets rather than a rule that cannot hold still.
    const perJunction = junctionIds
      .map((id) => alerts.filter((a) => a.junctionId === id).length)
      .sort((a, b) => a - b);
    const spread =
      (quantile(perJunction, 0.75) - quantile(perJunction, 0.25)) /
      Math.max(median(perJunction), 1);
    if (spread > MAX_RATE_SPREAD) continue;

    const selfCleared = durations.filter((d) => d < SELF_CLEAR_SECONDS);
    const p95 = quantile(durations, 0.95);
    const debounceSeconds = Math.max(MIN_DEBOUNCE_SECONDS, Math.ceil(p95));
    const share = junctionIds.length / input.junctionCount;
    const ruleName = rule.replace(/_/g, ' ');

    const title = `Hardware alerts flapping: ${ruleName}`;
    const analysis =
      `${ruleName} opened ${alerts.length} alerts on ${junctionIds.length} of ` +
      `${input.junctionCount} junctions in the last ${input.windowMinutes} minutes, and cleared itself ` +
      `in ${round(median(durations))} s at the median (${round(p95)} s at p95). ` +
      `A condition that holds for ${debounceSeconds} s before the alert opens would cover ` +
      `95% of these without hiding a real fault.`;

    findings.push({
      key: `flapping:${rule}`,
      rule,
      junctionIds,
      alertIds: alerts.map((a) => a.id),
      openCount: alerts.length,
      selfCleared: selfCleared.length,
      medianOpenSeconds: round(median(durations)),
      p95OpenSeconds: round(p95),
      debounceSeconds,
      severity: 'warning',
      confidence: round(
        Math.min(0.98, 0.6 + share * 0.3 + Math.min(alerts.length, 1000) / 5000),
        2
      ),
      title,
      titleI18n: text(KEYS.flapping.title, title, { rule: ruleName }),
      analysis,
      analysisI18n: text(KEYS.flapping.analysis, analysis, {
        rule: ruleName,
        count: alerts.length,
        junctions: junctionIds.length,
        total: input.junctionCount,
        minutes: input.windowMinutes,
        median: round(median(durations)),
        p95: round(p95),
        debounce: debounceSeconds,
      }),
    });
  }

  return findings.sort((a, b) => b.openCount - a.openCount);
}
