'use client';

import { useLocale, useTranslations } from 'next-intl';
import { phaseLabelFromParams, type JunctionTranslate } from '@/lib/junction/phaseLabel';

/**
 * Text the API sends as a message key and its parameters. `text` is the
 * English sentence the backend wrote, kept for rows that predate the keys.
 */
export interface ServerText {
  key: string;
  params?: Record<string, string | number>;
  text?: string | null;
}

const PLACEHOLDER = /\{(\w+)/g;

/** The placeholders a message uses that the parameters do not fill. */
function unfilled(raw: unknown, params: Record<string, string | number> | undefined): string[] {
  if (typeof raw !== 'string') return [];
  return [...raw.matchAll(PLACEHOLDER)]
    .map((match) => match[1])
    .filter((name) => params?.[name] === undefined);
}

/**
 * A message that names a phase carries the parts its label is built from —
 * `legs` and `turns` — and one that lists phases carries them in `phaseList`,
 * as `legs:turns` pairs. The label is built here, in the reader's language, so
 * no reader ever sees the English name stored with the junction.
 */
function withPhaseLabels(
  params: Record<string, string | number> | undefined,
  t: JunctionTranslate,
  locale: string
): Record<string, string | number> | undefined {
  if (!params) return params;
  const next: Record<string, string | number> = { ...params };
  if (params.legs !== undefined && params.turns !== undefined) {
    next.label = phaseLabelFromParams(params, t);
  }
  if (typeof params.phaseList === 'string') {
    const labels = params.phaseList
      .split(';')
      .filter(Boolean)
      .map((entry) => {
        const [legs = '', turns = ''] = entry.split(':');
        return phaseLabelFromParams({ legs, turns }, t);
      });
    next.phases = new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(
      labels
    );
  }
  return next;
}

/**
 * Renders what the API sent, in the reader's language. A key the message files
 * do not have — an old row, or a release from before the keys — falls back to
 * the English text rather than showing the key path, and so does a row whose
 * key is known but whose parameters were never stored.
 */
export function useServerText() {
  const t = useTranslations();
  const tJunction = useTranslations('junction');
  const locale = useLocale();

  return (value: ServerText | string | null | undefined): string => {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value;
    const fallback = value.text ?? '';
    if (!value.key || !t.has(value.key)) return fallback;
    const params = withPhaseLabels(value.params, tJunction, locale);
    if (unfilled(t.raw(value.key), params).length > 0) return fallback;
    try {
      return t(value.key, params);
    } catch {
      return fallback;
    }
  };
}
