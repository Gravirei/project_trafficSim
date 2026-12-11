'use client';

import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { usePreferences } from '@/components/preferences/PreferencesProvider';
import type { ApiPreferencesCard } from '@/lib/api/types';
import { levelLabel, levelOf } from './levels';

/**
 * The language and theme options, as buttons.
 *
 * Pressing one applies it directly: it never calls the model, exactly as the
 * summary card's period buttons never do. What is marked is what the console
 * is showing now, so the card stays right after a change.
 */
export function PreferencesCard({ card }: { card: ApiPreferencesCard }) {
  const t = useTranslations('agent');
  const tTheme = useTranslations('theme');
  const { locale, theme, setPreferences } = usePreferences();
  const titleId = useId();
  const level = levelOf(0);

  return (
    <section className="axc-card" role="region" aria-labelledby={titleId}>
      <div className="axc-ch">
        <span className={`risk ${level.className}`}>{levelLabel(t, 0)}</span>
        <b id={titleId}>{t('preferences.title')}</b>
      </div>

      <div className="axc-cb">
        <div className="axc-hint">{t('preferences.language')}</div>
        <div className="axc-period" role="group" aria-label={t('preferences.language')}>
          {card.languages.map((language) => (
            <button
              key={language.code}
              type="button"
              aria-pressed={language.code === locale}
              onClick={() => setPreferences({ locale: language.code })}
            >
              {language.nativeName}
            </button>
          ))}
        </div>

        <div className="axc-hint">{t('preferences.theme')}</div>
        <div className="axc-period" role="group" aria-label={t('preferences.theme')}>
          {card.themes.map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={mode === theme}
              onClick={() => setPreferences({ theme: mode })}
            >
              {tTheme(mode)}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
