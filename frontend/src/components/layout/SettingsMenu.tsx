'use client';

import { useEffect, useRef, type KeyboardEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Settings } from 'lucide-react';
import { routing } from '@/i18n/routing';
import { usePreferences } from '@/components/preferences/PreferencesProvider';
import type { ApiLocale, ApiThemeMode } from '@/lib/api/types';

const THEMES: ApiThemeMode[] = ['dark', 'light', 'system'];

/** The square pixel icons the marketing toggle uses, plus one for `system`. */
function ThemeIcon({ mode }: { mode: ApiThemeMode }) {
  if (mode === 'light') {
    return (
      <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <rect x="5" y="5" width="6" height="6" />
        <rect x="7" y="0" width="2" height="3" />
        <rect x="7" y="13" width="2" height="3" />
        <rect x="0" y="7" width="3" height="2" />
        <rect x="13" y="7" width="3" height="2" />
        <rect x="2" y="2" width="2" height="2" />
        <rect x="12" y="2" width="2" height="2" />
        <rect x="2" y="12" width="2" height="2" />
        <rect x="12" y="12" width="2" height="2" />
      </svg>
    );
  }
  if (mode === 'dark') {
    return (
      <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <rect x="5" y="1" width="5" height="2" />
        <rect x="3" y="3" width="4" height="2" />
        <rect x="2" y="5" width="4" height="6" />
        <rect x="3" y="11" width="4" height="2" />
        <rect x="5" y="13" width="7" height="2" />
        <rect x="7" y="11" width="7" height="2" />
        <rect x="12" y="9" width="3" height="2" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <rect x="2" y="2" width="12" height="2" />
      <rect x="2" y="2" width="2" height="8" />
      <rect x="12" y="2" width="2" height="8" />
      <rect x="2" y="10" width="12" height="2" />
      <rect x="7" y="12" width="2" height="1" />
      <rect x="5" y="13" width="6" height="1" />
    </svg>
  );
}

/**
 * The gear in the sidebar footer and the menu it opens.
 *
 * A choice applies at once — there is nothing to save — so the menu is a menu
 * rather than a form: the arrow keys move between the options, Escape closes
 * it, and the focus goes back to the gear so the keyboard is never stranded.
 */
export function SettingsMenu() {
  const t = useTranslations('nav');
  const tTheme = useTranslations('theme');
  const tLocale = useTranslations('locale');
  const { locale, theme, setPreferences, settingsOpen, setSettingsOpen } = usePreferences();

  const gearRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const close = () => {
    setSettingsOpen(false);
    gearRef.current?.focus();
  };

  // A click anywhere else closes it, as a menu does.
  useEffect(() => {
    if (!settingsOpen) return;
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || gearRef.current?.contains(target)) return;
      setSettingsOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [settingsOpen, setSettingsOpen]);

  // Opening puts the focus on what is already chosen.
  useEffect(() => {
    if (!settingsOpen) return;
    const menu = menuRef.current;
    if (!menu) return;
    (
      menu.querySelector<HTMLElement>('[aria-current="true"]') ??
      menu.querySelector<HTMLElement>('[role="menuitem"]')
    )?.focus();
  }, [settingsOpen]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === 'Tab') {
      setSettingsOpen(false);
      return;
    }
    if (items.length === 0) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    const move = (to: number) => {
      event.preventDefault();
      items[(to + items.length) % items.length].focus();
    };
    if (event.key === 'ArrowDown') move(at + 1);
    else if (event.key === 'ArrowUp') move(at - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(items.length - 1);
  };

  const choose = (next: { locale?: ApiLocale; theme?: ApiThemeMode }) => {
    setPreferences(next);
    close();
  };

  return (
    <div className="setmenu-wrap">
      <button
        ref={gearRef}
        type="button"
        className="gear"
        aria-haspopup="menu"
        aria-expanded={settingsOpen}
        aria-label={t('settings')}
        title={t('settings')}
        onClick={() => setSettingsOpen(!settingsOpen)}
      >
        <Settings className="h-4 w-4" />
      </button>

      {settingsOpen && (
        <div
          className="setmenu"
          role="menu"
          aria-label={t('settings')}
          ref={menuRef}
          onKeyDown={onKeyDown}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node)) setSettingsOpen(false);
          }}
        >
          <div role="group" aria-label={t('settingsLanguage')}>
            <div className="setmenu-h" aria-hidden="true">
              {t('settingsLanguage')}
            </div>
            {routing.locales.map((code) => (
              <button
                key={code}
                type="button"
                role="menuitem"
                aria-current={code === locale}
                onClick={() => choose({ locale: code })}
              >
                {tLocale(code)}
              </button>
            ))}
          </div>

          <div role="group" aria-label={t('settingsTheme')}>
            <div className="setmenu-h" aria-hidden="true">
              {t('settingsTheme')}
            </div>
            {THEMES.map((mode) => (
              <button
                key={mode}
                type="button"
                role="menuitem"
                aria-current={mode === theme}
                onClick={() => choose({ theme: mode })}
              >
                <ThemeIcon mode={mode} />
                {tTheme(mode)}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
