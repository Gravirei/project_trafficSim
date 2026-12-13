'use client';

import { useTranslations } from 'next-intl';
import { fieldIndex, fieldKind, type FieldKey, type FieldKind } from '@/lib/timing/plan';

/**
 * The names of a plan's fields, in the reader's language.
 *
 * On a junction the AI tunes, a shortest and longest green are limits people
 * set, so they are called limits there; everywhere else they are the range
 * adaptive mode works inside.
 *
 * `phaseLabels` are the phases as the reader knows them — built from what each
 * phase serves — never the English name stored with the junction.
 */
export function useFieldLabels(phaseLabels: string[], ai: boolean) {
  const t = useTranslations('timing');
  const key = (kind: FieldKind): string => {
    if (kind === 'yellow' || kind === 'allred' || kind === 'green') return kind;
    return `${kind === 'minGreen' ? 'min' : 'max'}${ai ? 'Limit' : 'Green'}`;
  };

  return {
    /** "Green, P1 E · W · through + left" — the field and the phase it belongs to. */
    full: (field: FieldKey): string => {
      const idx = fieldIndex(field);
      const name = key(fieldKind(field));
      return idx === null
        ? t(`field.${name}`)
        : t(`field.${name}`, { phase: idx + 1, name: phaseLabels[idx] ?? '' });
    },
    /** "Green" — the field alone, for a message under it. */
    short: (kind: FieldKind): string => t(`fieldShort.${key(kind)}`),
  };
}
