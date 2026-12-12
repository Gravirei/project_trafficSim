'use client';

import { useTranslations } from 'next-intl';
import { routing } from '@/i18n/routing';
import type { ApiLocale } from '@/lib/api/types';
import { useLocaleSwitch } from '@/lib/i18n/useLocaleSwitch';
import { savePreferences } from '@/lib/preferences/account';

/** The four languages, each in its own name. */
export function LocaleMenu() {
  const t = useTranslations('marketing.locales');
  const { locale, pending, select } = useLocaleSwitch();

  function choose(code: ApiLocale) {
    if (code === locale) return;
    select(code);
    // Signed in, the choice belongs to the account too; signed out there is
    // nothing to save it to.
    savePreferences({ locale: code });
  }

  return (
    <div className="locales">
      {routing.locales.map((code) => (
        <button
          key={code}
          type="button"
          onClick={() => choose(code)}
          aria-current={code === locale}
          disabled={pending}
        >
          {t(code)}
        </button>
      ))}
    </div>
  );
}
