import { text } from '../../i18n/text';
import { KEYS } from '../../i18n/keys/inbox';
import { round, type Finding, type JunctionSample } from './types';

/**
 * A junction left in fixed or manual timing whose wait is at least twice what
 * the same junction manages under adaptive control is a mode mismatch. The
 * proposal is always to switch it back; the simulator test attached to it is
 * what makes it more than an opinion.
 */

export interface ModeMismatchInput {
  now: Date;
  windowMinutes: number;
  junctions: JunctionSample[];
}

export interface ModeMismatchFinding extends Finding {
  junctionId: string;
  code: string;
  name: string;
  mode: string;
  avgWait: number;
  baselineWait: number;
  ratio: number;
}

/** Twice its own adaptive baseline is the bar. */
const MIN_RATIO = 2;
/** Below this the baseline is noise, not a baseline. */
const MIN_BASELINE_SECONDS = 2;

export function findModeMismatches(input: ModeMismatchInput): ModeMismatchFinding[] {
  const findings: ModeMismatchFinding[] = [];

  for (const junction of input.junctions) {
    if (junction.mode !== 'fixed' && junction.mode !== 'manual') continue;
    if (junction.baselineWait < MIN_BASELINE_SECONDS) continue;

    const ratio = junction.avgWait / junction.baselineWait;
    if (ratio < MIN_RATIO) continue;

    const title = `Switch ${junction.code} back to adaptive`;

    findings.push({
      key: `mode:${junction.junctionId}`,
      junctionId: junction.junctionId,
      code: junction.code,
      name: junction.name,
      mode: junction.mode,
      avgWait: round(junction.avgWait),
      baselineWait: round(junction.baselineWait),
      ratio: round(ratio, 2),
      severity: ratio >= 3 ? 'warning' : 'info',
      confidence: round(Math.min(0.95, 0.6 + (ratio - MIN_RATIO) * 0.1), 2),
      title,
      titleI18n: text(KEYS.mode.title, title, { code: junction.code }),
      analysis:
        `${junction.code} ${junction.name} has been in ${junction.mode} mode and its average wait over the ` +
        `last ${input.windowMinutes} minutes is ${round(junction.avgWait)} s, against ${round(junction.baselineWait)} s ` +
        `under adaptive control — ${round(ratio, 1)}× its own baseline.`,
    });
  }

  return findings.sort((a, b) => b.ratio - a.ratio);
}
