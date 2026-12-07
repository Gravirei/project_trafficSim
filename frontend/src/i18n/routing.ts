import { defineRouting } from 'next-intl/routing';

/**
 * Locale lives in a cookie rather than the URL. The site is split into a
 * public marketing page and an authenticated operator console; keeping
 * locale out of the path means that split stays a single clean prefix
 * (`/` marketing, `/app` console) instead of a locale matrix on top of it.
 */
export const routing = defineRouting({
  locales: ['en', 'zh', 'ja', 'ko'],
  defaultLocale: 'en',
  localePrefix: 'never',
});

export type AppLocale = (typeof routing.locales)[number];
