import type { ApiTimingPatch, ApiTimingPlan, ApiTimingValues } from '@/lib/api/types';

/**
 * A timing plan as the desk edits it: the clearance for the whole junction and
 * one fixed green, one shortest green and one longest green per phase.
 *
 * Fields are addressed by a short key — `g.2` is phase 3's fixed green, `lo.2`
 * its shortest, `hi.2` its longest — so a slider, its number box, its message
 * and its line in a diff all name the same thing.
 */

export interface TimingValues {
  yellow: number;
  allred: number;
  greens: number[];
  minGreens: number[];
  maxGreens: number[];
}

export type FieldKind = 'yellow' | 'allred' | 'green' | 'minGreen' | 'maxGreen';
export type FieldKey = 'yellow' | 'allred' | `g.${number}` | `lo.${number}` | `hi.${number}`;

export function fieldKeys(phaseCount: number): FieldKey[] {
  return [
    ...Array.from({ length: phaseCount }, (_, idx) => `g.${idx}` as FieldKey),
    'yellow',
    'allred',
    ...Array.from(
      { length: phaseCount },
      (_, idx) => [`lo.${idx}`, `hi.${idx}`] as FieldKey[]
    ).flat(),
  ];
}

export function fieldKind(key: FieldKey): FieldKind {
  if (key === 'yellow' || key === 'allred') return key;
  const [prefix] = key.split('.');
  return prefix === 'g' ? 'green' : prefix === 'lo' ? 'minGreen' : 'maxGreen';
}

/** The phase a field belongs to, or null for the two clearance values. */
export function fieldIndex(key: FieldKey): number | null {
  if (key === 'yellow' || key === 'allred') return null;
  return Number(key.split('.')[1]);
}

export function readField(plan: TimingValues, key: FieldKey): number {
  const idx = fieldIndex(key);
  if (key === 'yellow') return plan.yellow;
  if (key === 'allred') return plan.allred;
  const kind = fieldKind(key);
  if (kind === 'green') return plan.greens[idx!];
  return kind === 'minGreen' ? plan.minGreens[idx!] : plan.maxGreens[idx!];
}

/** A new plan with one field changed; the plan passed in is left alone. */
export function writeField(plan: TimingValues, key: FieldKey, value: number): TimingValues {
  const idx = fieldIndex(key);
  if (key === 'yellow') return { ...plan, yellow: value };
  if (key === 'allred') return { ...plan, allred: value };
  const kind = fieldKind(key);
  const list =
    kind === 'green' ? plan.greens : kind === 'minGreen' ? plan.minGreens : plan.maxGreens;
  const next = [...list];
  next[idx!] = value;
  return kind === 'green'
    ? { ...plan, greens: next }
    : kind === 'minGreen'
      ? { ...plan, minGreens: next }
      : { ...plan, maxGreens: next };
}

export function valuesFromPlan(plan: ApiTimingPlan): TimingValues {
  return {
    yellow: plan.yellow,
    allred: plan.allred,
    greens: plan.phases.map((phase) => phase.green),
    minGreens: plan.phases.map((phase) => phase.minGreen),
    maxGreens: plan.phases.map((phase) => phase.maxGreen),
  };
}

/** A plan as it was stored, from the audit log or a notice. */
export function valuesFromApi(values: ApiTimingValues): TimingValues {
  const phases = [...values.phases].sort((a, b) => a.idx - b.idx);
  return {
    yellow: values.yellow,
    allred: values.allred,
    greens: phases.map((phase) => phase.green),
    minGreens: phases.map((phase) => phase.minGreen),
    maxGreens: phases.map((phase) => phase.maxGreen),
  };
}

export function changedFields(base: TimingValues, draft: TimingValues): FieldKey[] {
  const count = Math.max(base.greens.length, draft.greens.length);
  return fieldKeys(count).filter((key) => readField(base, key) !== readField(draft, key));
}

/** What to send to the API: the whole draft, so every phase is named. */
export function toPatch(plan: TimingValues): ApiTimingPatch {
  return {
    yellow: plan.yellow,
    allred: plan.allred,
    phases: plan.greens.map((green, idx) => ({
      idx,
      green,
      minGreen: plan.minGreens[idx],
      maxGreen: plan.maxGreens[idx],
    })),
  };
}

/** Every green and clearance is a real, positive number of seconds. */
export function isPlayable(plan: TimingValues): boolean {
  return (
    plan.greens.every((green) => Number.isFinite(green) && green > 0) &&
    Number.isFinite(plan.yellow) &&
    plan.yellow > 0 &&
    Number.isFinite(plan.allred) &&
    plan.allred >= 0
  );
}
