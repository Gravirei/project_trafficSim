'use client';

import { useTransition } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { routing } from '@/i18n/routing';

const COOKIE = 'NEXT_LOCALE';
const ONE_YEAR = 60 * 60 * 24 * 365;

/**
 * next-intl runs with localePrefix: 'never', so the locale is a cookie. Setting
 * it and refreshing lets the server re-render in the new language.
 */
export function LocaleMenu() {
  const locale = useLocale();
  const t = useTranslations('marketing.locales');
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function select(next: string) {
    if (next === locale) return;
    document.cookie = `${COOKIE}=${next}; path=/; max-age=${ONE_YEAR}; samesite=lax`;
    startTransition(() => router.refresh());
  }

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
