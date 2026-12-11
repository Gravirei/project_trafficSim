/**
 * Which language a piece of prose was written in, as far as its script tells.
 *
 * Text a model wrote cannot be keyed — the console has no translation for it —
 * so the inbox stores the language it was written in next to the text, and the
 * reader is told when that is not the language they are reading in.
 */

export type TextLanguage = 'en' | 'ja' | 'zh' | 'ko';

const HANGUL = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/g;
const KANA = /[\u3040-\u30FF]/g;
const HAN = /[\u3400-\u4DBF\u4E00-\u9FFF]/g;

function count(text: string, pattern: RegExp): number {
  return (text.match(pattern) ?? []).length;
}

/**
 * Kana is what separates Japanese from Chinese, so it is asked first; Korean
 * is written in hangul, which no other of the four uses. Anything else is read
 * as English, which is what the console's own templates are written in.
 */
export function detectLanguage(...parts: Array<string | null | undefined>): TextLanguage {
  const text = parts.filter((part): part is string => Boolean(part)).join(' ');
  const hangul = count(text, HANGUL);
  if (hangul > 0) return 'ko';
  if (count(text, KANA) > 0) return 'ja';
  if (count(text, HAN) > 0) return 'zh';
  return 'en';
}
