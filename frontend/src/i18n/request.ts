import { cookies, headers } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import { routing, type AppLocale } from './routing';
import { LOCALE_COOKIE } from '@/lib/preferences/browser';

/**
 * The locale, with no i18n routing.
 *
 * A path segment would make every language a different route, and changing it
 * remounts the whole tree; a cookie keeps the URL — and the page — the same.
 * A first visit has no cookie, so the browser's own language decides, and
 * anything unknown falls back to English.
 */

function isLocale(value: string | undefined | null): value is AppLocale {
  return typeof value === 'string' && (routing.locales as readonly string[]).includes(value);
}

/** The first language in an Accept-Language header the console is written in. */
function fromAcceptLanguage(header: string | null): AppLocale | null {
  if (!header) return null;
  const tags = header
    .split(',')
    .map((part) => part.split(';')[0]?.trim().toLowerCase() ?? '')
    .filter(Boolean);
  for (const tag of tags) {
    if (isLocale(tag)) return tag;
    // "zh-CN" and "ja-JP" are the same language to this console.
    const base = tag.split('-')[0];
    if (isLocale(base)) return base;
  }
  return null;
}

/** Exported for its own tests: nothing here needs a request to be exercised. */
export function pickLocale(cookie: string | undefined, acceptLanguage: string | null): AppLocale {
  if (isLocale(cookie)) return cookie;
  return fromAcceptLanguage(acceptLanguage) ?? routing.defaultLocale;
}

export default getRequestConfig(async () => {
  const store = await cookies();
  const acceptLanguage = (await headers()).get('accept-language');
  const locale = pickLocale(store.get(LOCALE_COOKIE)?.value, acceptLanguage);

  return {
    locale,
    messages: (await import(`../messages/${locale}.json`)).default,
  };
});
