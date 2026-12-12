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
import { readLocale, readThemeMode } from '@/lib/preferences/browser';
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
 * The browser applies a change immediately and the account keeps a copy so a
 * sign-in from another browser starts where this one left off. The account's
 * copy is written at sign-in and nowhere else: after that the browser is the
 * source of truth, because it is the only place a choice can have been made
 * since.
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

  // Once per account: if the account's copy is older than what this browser
  // shows, the account is brought up to date. The values are read again when
  // the save is made, so a choice made while the fetch was on its way wins.
  const syncedFor = useRef<number | null>(null);
  useEffect(() => {
    if (status !== 'ready' || !session) {
      // Signed out: whoever signs in next is a new sign-in.
      syncedFor.current = null;
      return;
    }
    if (syncedFor.current === session.user.id) return;
    syncedFor.current = session.user.id;

    void api
      .getPreferences()
      .then((saved) => {
        const here = { locale: readLocale(), theme: readThemeMode() };
        const patch = {
          ...(here.locale && here.locale !== saved.locale
            ? { locale: here.locale as ApiLocale }
            : {}),
          ...(here.theme && here.theme !== saved.theme ? { theme: here.theme } : {}),
        };
        if (Object.keys(patch).length === 0) return;
        void api.updatePreferences(patch).catch(() => {
          // The console already shows the choice; the account catches up on
          // the next sign-in.
        });
      })
      .catch(() => {
        // No answer, nothing to reconcile.
      });
  }, [api, session, status]);

  const setPreferences = useCallback(
    (next: { locale?: ApiLocale; theme?: ApiThemeMode }) => {
      // The UI first, the account in parallel: nothing reads the account back
      // during a switch.
      if (next.locale && next.locale !== locale) select(next.locale);
      if (next.theme && next.theme !== mode) setMode(next.theme);

      const patch = {
        ...(next.locale ? { locale: next.locale } : {}),
        ...(next.theme ? { theme: next.theme } : {}),
      };
      if (Object.keys(patch).length === 0) return;
      void api.updatePreferences(patch).catch(() => {
        // The change is already on screen; failing to save it must not take it
        // back.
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
