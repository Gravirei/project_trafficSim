/**
 * Where the browser keeps the reader's own language and theme.
 *
 * next-intl reads the locale from a cookie and the theme lives in local
 * storage, so these two writers are the only places either is written. A
 * sign-in writes both before the console is entered; everything else writes
 * through the two providers.
 */

export type Locale = 'en' | 'zh' | 'ja' | 'ko';
/** What a person chooses; `system` follows the operating system. */
export type ThemeMode = 'dark' | 'light' | 'system';

export const LOCALE_COOKIE = 'NEXT_LOCALE';
export const APPEARANCE_KEY = 'greenwave-appearance';

const ONE_YEAR = 60 * 60 * 24 * 365;

export function writeLocale(locale: string): void {
  document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=${ONE_YEAR}; samesite=lax`;
}

/** The cookie as it stands now, which is the freshest value there is. */
export function readLocale(): string | null {
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${LOCALE_COOKIE}=([^;]+)`));
  return match ? decodeURIComponent(match[1]) : null;
}

export function writeThemeMode(mode: ThemeMode): void {
  try {
    window.localStorage.setItem(APPEARANCE_KEY, JSON.stringify({ mode }));
  } catch {
    // Storage can be unavailable in private modes; the theme still applies to
    // the page that is open.
  }
}

export function readThemeMode(): ThemeMode | null {
  try {
    const raw = window.localStorage.getItem(APPEARANCE_KEY);
    if (!raw) return null;
    const mode = (JSON.parse(raw) as { mode?: string }).mode;
    return mode === 'dark' || mode === 'light' || mode === 'system' ? mode : null;
  } catch {
    return null;
  }
}
