import { describe, expect, it } from 'vitest';
import { pickLocale } from './request';

/**
 * The locale comes from the cookie, then from the browser's own language, then
 * from English. A path segment would have made every language a different
 * route, and switching it remounted the page.
 */

describe('picking the locale', () => {
  it('takes the cookie when it names a language the console has', () => {
    expect(pickLocale('ko', 'en-US,en;q=0.9')).toBe('ko');
    expect(pickLocale('zh', null)).toBe('zh');
  });

  it('falls back to the browser’s language on a first visit', () => {
    expect(pickLocale(undefined, 'ja-JP,ja;q=0.9,en;q=0.8')).toBe('ja');
    expect(pickLocale(undefined, 'zh-CN,zh;q=0.9')).toBe('zh');
    expect(pickLocale(undefined, 'ko')).toBe('ko');
  });

  it('reads the region as the language it belongs to', () => {
    expect(pickLocale(undefined, 'en-GB')).toBe('en');
    expect(pickLocale(undefined, 'zh-TW')).toBe('zh');
  });

  it('skips languages the console is not written in', () => {
    expect(pickLocale(undefined, 'fr-FR,fr;q=0.9,ja;q=0.8')).toBe('ja');
  });

  it('falls back to English for a cookie or a header it does not know', () => {
    expect(pickLocale('fr', 'de-DE')).toBe('en');
    expect(pickLocale(undefined, 'de-DE,de;q=0.9')).toBe('en');
    expect(pickLocale(undefined, null)).toBe('en');
    expect(pickLocale('', '')).toBe('en');
  });
});
