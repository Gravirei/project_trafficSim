import { text } from '../../i18n/text';
import { KEYS } from '../../i18n/keys/inbox';
import { round, type Finding, type JunctionSample } from './types';

/**
 * A phase that reaches its maximum green on most cycles is asking for a longer
 * maximum. The proposal is a bigger cap, never beyond the configured ceiling,
 * and the safety layer splits it into steps.
 */

export interface MaxOutInput {
  now: Date;
  windowMinutes: number;
  junctions: JunctionSample[];
  currentMaxGreen: number;
  /** The configured ceiling; the proposal never exceeds it. */
  maxCeil: number;
}

export interface MaxOutFinding extends Finding {
  junctionId: string;
  code: string;
  name: string;
  maxOutShare: number;
  currentMaxGreen: number;
  proposedMaxGreen: number;
}

/** At least half the cycles have to be maxing out. */
const MIN_SHARE = 0.5;
/** Enough cycles for the share to mean anything. */
const MIN_CYCLES = 8;
/** How much longer a maxed-out phase is asked for. */
const STEP_SECONDS = 10;

export function findMaxOuts(input: MaxOutInput): MaxOutFinding[] {
  const findings: MaxOutFinding[] = [];

  for (const junction of input.junctions) {
    if (junction.mode !== 'ai') continue;
    if (junction.cycles < MIN_CYCLES) continue;

    const share = junction.maxOuts / junction.cycles;
    if (share < MIN_SHARE) continue;

    const proposed = Math.min(input.maxCeil, input.currentMaxGreen + STEP_SECONDS);
    if (proposed <= input.currentMaxGreen) continue;

    const title = `Raise the maximum green at ${junction.code}`;

    findings.push({
      key: `maxout:${junction.junctionId}`,
      junctionId: junction.junctionId,
      code: junction.code,
      name: junction.name,
      maxOutShare: round(share, 2),
      currentMaxGreen: input.currentMaxGreen,
      proposedMaxGreen: proposed,
      severity: 'info',
      confidence: round(Math.min(0.9, 0.55 + share * 0.3), 2),
      title,
      titleI18n: text(KEYS.maxOut.title, title, { code: junction.code }),
      analysis:
        `${junction.code} ${junction.name} reached its maximum green on ${Math.round(share * 100)}% of ` +
        `the last ${junction.cycles} greens, so the cap is what is holding the phase back. ` +
        `Raising it from ${input.currentMaxGreen} s to ${proposed} s stays inside the configured ` +
        `ceiling of ${input.maxCeil} s.`,
    });
  }

  return findings.sort((a, b) => b.maxOutShare - a.maxOutShare);
}
