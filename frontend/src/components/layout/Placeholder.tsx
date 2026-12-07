'use client';

import { useTranslations } from 'next-intl';

/**
 * Screens are rebuilt one stage at a time. Until a screen lands, its route
 * renders this instead of a half-wired page.
 */
export function Placeholder({ stage, titleKey }: { stage: number; titleKey: string }) {
  const t = useTranslations('placeholder');
  const nav = useTranslations('nav');

  return (
    <div className="grid h-full place-items-center px-8">
      <div className="max-w-md text-center">
        <div className="lbl">
          {t('stage')} {stage}
        </div>
        <h1 className="mt-3 text-2xl font-light">{nav(titleKey)}</h1>
        <p className="mt-2 text-muted">{t('body')}</p>
      </div>
    </div>
  );
}
