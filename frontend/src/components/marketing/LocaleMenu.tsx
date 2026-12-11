'use client';

import { useTranslations } from 'next-intl';
import { routing } from '@/i18n/routing';
import { useLocaleSwitch } from '@/lib/i18n/useLocaleSwitch';

/** The four languages, each in its own name. */
export function LocaleMenu() {
  const t = useTranslations('marketing.locales');
  const { locale, pending, select } = useLocaleSwitch();

  return (
    <div className="locales">
      {routing.locales.map((code) => (
        <button
          key={code}
          type="button"
          onClick={() => select(code)}
          aria-current={code === locale}
          disabled={pending}
        >
          {t(code)}
        </button>
      ))}
    </div>
  );
}
