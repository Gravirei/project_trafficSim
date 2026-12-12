'use client';

import { useCallback, useTransition } from 'react';
import { useLocale } from 'next-intl';
import { useRouter } from 'next/navigation';
import { writeLocale } from '@/lib/preferences/browser';

/**
 * next-intl runs with localePrefix: 'never', so the locale is a cookie. Setting
 * it and refreshing lets the server re-render in the new language.
 *
 * The marketing menu and the console's settings both switch through here, so
 * there is one way the language changes and not two that can drift.
 */
export function useLocaleSwitch() {
  const locale = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const select = useCallback(
    (next: string) => {
      if (next === locale) return;
      writeLocale(next);
      startTransition(() => router.refresh());
    },
    [locale, router]
  );

  return { locale, pending, select };
}
