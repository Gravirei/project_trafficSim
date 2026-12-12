import type { ApiTimingLimits } from '@/lib/api/types';
import { cycleLength } from './estimate';
import {
  fieldIndex,
  fieldKeys,
  fieldKind,
  readField,
  type FieldKey,
  type FieldKind,
  type TimingValues,
} from './plan';

/**
 * What is wrong with a draft, before anyone asks the controller.
 *
 * A red problem means the controller would refuse the plan, so it cannot be
 * applied; an amber one is something a person should know about and may still
 * apply. The limits are the ones the API enforces, so the two cannot disagree.
 */

export type ProblemCode =
  | 'notANumber'
  | 'tooShort'
  | 'tooShortSafety'
  | 'tooLong'
  | 'longestNotAboveShortest'
  | 'aiPulledInside'
  | 'shortForPedestrians'
  | 'longCycle';

export interface Problem {
  /** The field the message belongs under: a field key, `ai.N` or `cycle`. */
  field: string;
  severity: 'bad' | 'warn';
  code: ProblemCode;
  kind?: FieldKind;
  idx?: number;
  /** The limit for a too-short or too-long value, or the cycle length. */
  seconds?: number;
  from?: number;
  to?: number;
  /** How long a driver who just missed a green waits, for a long cycle. */
  wait?: number;
}

export interface ValidateInput {
  plan: TimingValues;
  limits: ApiTimingLimits;
  /** What each phase is: a through phase or a right-turn one. */
  kinds: Array<'thru' | 'left'>;
  /** A phase that serves nothing but right turns, where a short green is fine. */
  rightTurnOnly: boolean[];
  /** The range the AI uses in each phase, when the junction is in AI mode. */
  ai: Array<{ min: number; max: number } | null>;
}

export function fieldLimits(
  key: FieldKey,
  kinds: Array<'thru' | 'left'>,
  limits: ApiTimingLimits
): { min: number; max: number } {
  const kind = fieldKind(key);
  if (kind === 'yellow') return limits.yellow;
  if (kind === 'allred') return limits.allred;
  if (kind === 'minGreen' || kind === 'maxGreen') return limits.range;
  const idx = fieldIndex(key) ?? 0;
  return limits[kinds[idx] ?? 'thru'];
}

export function problems(input: ValidateInput): Problem[] {
  const { plan, limits, kinds, rightTurnOnly, ai } = input;
  const found: Problem[] = [];
  const byField = new Map<string, Problem[]>();
  const add = (problem: Problem) => {
    found.push(problem);
    byField.set(problem.field, [...(byField.get(problem.field) ?? []), problem]);
  };
  const has = (field: string) => (byField.get(field)?.length ?? 0) > 0;

  for (const key of fieldKeys(plan.greens.length)) {
    const value = readField(plan, key);
    const { min, max } = fieldLimits(key, kinds, limits);
    const kind = fieldKind(key);
    const idx = fieldIndex(key) ?? undefined;
    if (!Number.isFinite(value)) {
      add({ field: key, severity: 'bad', code: 'notANumber', kind, idx });
    } else if (value < min) {
      add({
        field: key,
        severity: 'bad',
        code: kind === 'yellow' || kind === 'allred' ? 'tooShortSafety' : 'tooShort',
        kind,
        idx,
        seconds: min,
      });
    } else if (value > max) {
      add({ field: key, severity: 'bad', code: 'tooLong', kind, idx, seconds: max });
    }
  }

  plan.greens.forEach((_, idx) => {
    const lo = `lo.${idx}`;
    const hi = `hi.${idx}`;
    if (!has(lo) && !has(hi)) {
      if (plan.minGreens[idx] >= plan.maxGreens[idx]) {
        add({ field: hi, severity: 'bad', code: 'longestNotAboveShortest', kind: 'maxGreen', idx });
      } else {
        const range = ai[idx];
        if (range && (range.min < plan.minGreens[idx] || range.max > plan.maxGreens[idx])) {
          add({
            field: `ai.${idx}`,
            severity: 'warn',
            code: 'aiPulledInside',
            kind: 'maxGreen',
            idx,
            from: range.min,
            to: range.max,
          });
        }
      }
    }
    if (!has(`g.${idx}`) && !rightTurnOnly[idx] && plan.greens[idx] < 10) {
      add({ field: `g.${idx}`, severity: 'warn', code: 'shortForPedestrians', kind: 'green', idx });
    }
  });

  const cycle = cycleLength(plan);
  if (Number.isFinite(cycle) && cycle > 120) {
    const shortest = Math.min(...plan.greens);
    add({
      field: 'cycle',
      severity: 'warn',
      code: 'longCycle',
      seconds: cycle,
      wait: Number.isFinite(shortest) ? cycle - shortest : cycle,
    });
  }
  return found;
}

/** Whether the controller would refuse this draft. */
export function isBlocked(found: Problem[]): boolean {
  return found.some((problem) => problem.severity === 'bad');
}
