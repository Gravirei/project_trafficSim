import { text, type I18nText } from '../../i18n/text';
import { KEYS } from '../../i18n/keys/inbox';
import { phaseText } from '../../i18n/phase';
import { round, type Finding, type JunctionSample } from './types';

/**
 * A phase that reaches its longest green on most cycles is asking for a longer
 * limit. The proposal raises that phase's limit, never beyond the configured
 * ceiling, and a person decides.
 */

export interface MaxOutInput {
  now: Date;
  windowMinutes: number;
  junctions: JunctionSample[];
  /** The configured ceiling; the proposal never exceeds it. */
  maxCeil: number;
}

export interface MaxOutFinding extends Finding {
  junctionId: string;
  code: string;
  name: string;
  phaseIndex: number;
  phaseName: string;
  /** The phase as the console renders it, with the parts the label is built from. */
  phaseI18n: I18nText;
  maxOutShare: number;
  currentMaxGreen: number;
  proposedMaxGreen: number;
}

/** At least half the greens have to be maxing out. */
const MIN_SHARE = 0.5;
/** Enough greens for the share to mean anything. */
const MIN_GREENS = 8;
/** How much longer a maxed-out phase is asked for. */
const STEP_SECONDS = 10;

export function findMaxOuts(input: MaxOutInput): MaxOutFinding[] {
  const findings: MaxOutFinding[] = [];

  for (const junction of input.junctions) {
    if (junction.mode !== 'ai') continue;

    junction.phases.forEach((phase, idx) => {
      if (phase.greens < MIN_GREENS) return;
      const share = phase.maxOuts / phase.greens;
      if (share < MIN_SHARE) return;

      const proposed = Math.min(input.maxCeil, phase.maxGreen + STEP_SECONDS);
      if (proposed <= phase.maxGreen) return;

      const title = `Raise P${idx + 1}'s longest green at ${junction.code}`;

      findings.push({
        key: `maxout:${junction.junctionId}:${idx}`,
        junctionId: junction.junctionId,
        code: junction.code,
        name: junction.name,
        phaseIndex: idx,
        phaseName: phase.name,
        phaseI18n: phaseText(phase, junction.legNames),
        maxOutShare: round(share, 2),
        currentMaxGreen: phase.maxGreen,
        proposedMaxGreen: proposed,
        severity: 'info',
        confidence: round(Math.min(0.9, 0.55 + share * 0.3), 2),
        title,
        titleI18n: text(KEYS.maxOut.title, title, { code: junction.code, phase: idx + 1 }),
        analysis:
          `P${idx + 1} ${phase.name} at ${junction.code} reached its longest green on ` +
          `${Math.round(share * 100)}% of the last ${phase.greens} greens, so the limit is what ` +
          `is holding it back. Raising it from ${phase.maxGreen} s to ${proposed} s stays inside ` +
          `the configured ceiling of ${input.maxCeil} s.`,
      });
    });
  }

  return findings.sort((a, b) => b.maxOutShare - a.maxOutShare);
}
