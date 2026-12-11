'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useSession } from '@/components/auth/SessionProvider';
import { useAppearance, type ThemeMode } from '@/components/appearance/AppearanceProvider';
import { useLocaleSwitch } from '@/lib/i18n/useLocaleSwitch';
import { routing } from '@/i18n/routing';
import type { ApiLocale, ApiThemeMode } from '@/lib/api/types';

interface PreferencesValue {
  locale: ApiLocale;
  theme: ThemeMode;
  /** Applies a change at once, then saves it for this account. */
  setPreferences: (next: { locale?: ApiLocale; theme?: ApiThemeMode }) => void;
  /** The sidebar's settings menu, which the assistant can ask to open. */
  settingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;
}

const PreferencesContext = createContext<PreferencesValue | null>(null);

/**
 * The console's language and theme, and the one place either is changed.
 *
 * The browser applies a change immediately and the account keeps a copy, so a
 * sign-in from another browser starts where this one left off. On sign-in the
 * saved setting wins over whatever this browser happened to be showing.
 *
 * The marketing page is not wrapped in this: signed out there is nothing to
 * save to, and the page keeps its own local setting.
 */
export function PreferencesProvider({ children }: { children: ReactNode }) {
  const { api, status, session } = useSession();
  const { mode, setMode } = useAppearance();
  const { locale: rawLocale, select } = useLocaleSwitch();
  const [settingsOpen, setSettingsOpen] = useState(false);

  const locale: ApiLocale = routing.locales.includes(rawLocale as ApiLocale)
    ? (rawLocale as ApiLocale)
    : 'en';

  // Once per account: a sign-in is the only moment the saved setting may
  // override what this browser shows.
  const appliedFor = useRef<number | null>(null);
  useEffect(() => {
    if (status !== 'ready' || !session) {
      // Signed out: whoever signs in next is a new sign-in, even if it is the
      // same account, and the saved setting has to win again.
      appliedFor.current = null;
      return;
    }
    if (appliedFor.current === session.user.id) return;
    appliedFor.current = session.user.id;

    // Not cancelled on a re-render: the answer is still the account's, and a
    // change made while it was on its way is exactly what it would correct.
    void api
      .getPreferences()
      .then((saved) => {
        if (saved.locale && saved.locale !== locale) select(saved.locale);
        if (saved.theme && saved.theme !== mode) setMode(saved.theme);
      })
      .catch(() => {
        // Without an answer the browser's own setting stands, which is where
        // the reader already is.
      });
  }, [api, locale, mode, select, session, setMode, status]);

  const setPreferences = useCallback(
    (next: { locale?: ApiLocale; theme?: ApiThemeMode }) => {
      if (next.locale && next.locale !== locale) select(next.locale);
      if (next.theme && next.theme !== mode) setMode(next.theme);

      const patch = {
        ...(next.locale ? { locale: next.locale } : {}),
        ...(next.theme ? { theme: next.theme } : {}),
      };
      if (Object.keys(patch).length === 0) return;
      void api.updatePreferences(patch).catch(() => {
        // The change is already on screen; failing to save it must not take it
        // back. The next sign-in reads whatever the account really holds.
      });
    },
    [api, locale, mode, select, setMode]
  );

  const value = useMemo<PreferencesValue>(
    () => ({ locale, theme: mode, setPreferences, settingsOpen, setSettingsOpen }),
    [locale, mode, setPreferences, settingsOpen]
  );

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function usePreferences(): PreferencesValue {
  const ctx = useContext(PreferencesContext);
  if (!ctx) throw new Error('usePreferences must be used inside PreferencesProvider');
  return ctx;
}
