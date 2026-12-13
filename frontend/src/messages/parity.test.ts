import { describe, expect, it } from 'vitest';
import en from './en.json';
import ja from './ja.json';
import ko from './ko.json';
import zh from './zh.json';

/**
 * The four message files are one set of keys in four languages. A key missing
 * from a locale is not a fallback: next-intl renders the key path itself, so
 * the operator reads "dashboard.kpiOnline" instead of a label.
 */

type Messages = Record<string, unknown>;

const LOCALES: Array<[string, Messages]> = [
  ['ja', ja as Messages],
  ['zh', zh as Messages],
  ['ko', ko as Messages],
];

function flat(value: unknown, prefix = ''): Array<[string, string]> {
  if (typeof value === 'string') return [[prefix, value]];
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, child]) =>
    flat(child, prefix ? `${prefix}.${key}` : key)
  );
}

/** The names inside {…} in an ICU message, including the variable of a plural. */
function placeholders(value: string): string[] {
  return [...value.matchAll(/\{(\w+)/g)].map((match) => match[1]);
}

/**
 * What may stay identical to English: the brand, a shortcut glyph, the names
 * of the languages themselves, placeholders that show a sample value, the
 * figures on the marketing page, and acronyms or proper names that are the
 * same everywhere.
 */
const ALLOWED_SAME = [
  /^common\.appName$/,
  /^common\.searchShortcut$/,
  /^locale\./,
  /^auth\.emailPlaceholder$/,
  /^auth\.passwordPlaceholder$/,
  /^ai\.keyPlaceholder$/,
  /^maintainers\.invite\.usernamePlaceholder$/,
  /^maintainers\.invite\.emailPlaceholder$/,
  /^aiControl\.providers\.[a-z]+\.name$/,
  /^aiControl\.picker\.badgeJson$/,
  /^(analytics|history|experiments)\.modeNames\.ai$/,
  /^marketing\.brand$/,
  /^marketing\.contact\.footLeft$/,
  /^marketing\.locales\./,
  /^marketing\.numbers\./,
  /^marketing\.jobs\.glance\./,
  /^marketing\.modes\.rows\.ai\.name$/,
  /^desk\.mode\.ai$/,
  /^desk\.fleet\.cng$/,
  // The phase badge: "P1", the same label the API's own messages already use
  // in every language.
  /^timing\.phase$/,
  // What a phase label is made of: the words inside are translated, the marks
  // that join them are the same, and a message that is nothing but the label
  // has nothing to translate.
  /^junction\.phase\.(label|legJoin)$/,
  /^server\.phase\.label$/,
];

const allowedSame = (key: string): boolean => ALLOWED_SAME.some((pattern) => pattern.test(key));

const english = flat(en);
const englishKeys = english.map(([key]) => key).sort();

describe.each(LOCALES)('%s', (name, messages) => {
  const translated = new Map(flat(messages));

  it('has exactly the keys English has', () => {
    expect([...translated.keys()].sort()).toEqual(englishKeys);
  });

  it('has no empty value', () => {
    const empty = [...translated].filter(([, value]) => value.trim() === '').map(([key]) => key);
    expect(empty).toEqual([]);
  });

  it('keeps every placeholder the English value uses', () => {
    const lost = english
      .filter(([key, value]) => {
        const ours = placeholders(translated.get(key) ?? '');
        return placeholders(value).some((placeholder) => !ours.includes(placeholder));
      })
      .map(([key]) => key);
    expect(lost).toEqual([]);
  });

  it('translates rather than copying English', () => {
    const copied = english
      .filter(([key, value]) => translated.get(key) === value && !allowedSame(key))
      .map(([key]) => key);
    expect(copied).toEqual([]);
  });
});
