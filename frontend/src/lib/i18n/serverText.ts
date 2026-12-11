'use client';

import { useTranslations } from 'next-intl';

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
 * Renders what the API sent, in the reader's language. A key the message files
 * do not have — an old row, or a release from before the keys — falls back to
 * the English text rather than showing the key path, and so does a row whose
 * key is known but whose parameters were never stored.
 */
export function useServerText() {
  const t = useTranslations();

  return (value: ServerText | string | null | undefined): string => {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value;
    const fallback = value.text ?? '';
    if (!value.key || !t.has(value.key)) return fallback;
    if (unfilled(t.raw(value.key), value.params).length > 0) return fallback;
    try {
      return t(value.key, value.params);
    } catch {
      return fallback;
    }
  };
}
