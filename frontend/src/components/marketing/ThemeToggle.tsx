'use client';

import { useTranslations } from 'next-intl';
import { useAppearance } from '@/components/appearance/AppearanceProvider';
import { savePreferences } from '@/lib/preferences/account';

/**
 * The square pixel sun/moon toggle. It writes through `useAppearance` so the
 * marketing page and the console share one setting rather than each keeping
 * their own copy in the DOM. It always lands on a definite theme, even when
 * the saved setting is `system`: pressing it is a choice.
 */
export function ThemeToggle() {
  const t = useTranslations('marketing.topbar');
  const { resolved, setMode } = useAppearance();
  const label = resolved === 'dark' ? t('toLight') : t('toDark');

  function toggle() {
    const next = resolved === 'dark' ? 'light' : 'dark';
    setMode(next);
    // Signed in, the choice belongs to the account too; signed out there is
    // nothing to save it to.
    savePreferences({ theme: next });
  }

  return (
    <button
      type="button"
      className="theme-toggle"
      aria-label={label}
      title={label}
      onClick={toggle}
    >
      <svg className="sun" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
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
      <svg className="moon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <rect x="5" y="1" width="5" height="2" />
        <rect x="3" y="3" width="4" height="2" />
        <rect x="2" y="5" width="4" height="6" />
        <rect x="3" y="11" width="4" height="2" />
        <rect x="5" y="13" width="7" height="2" />
        <rect x="7" y="11" width="7" height="2" />
        <rect x="12" y="9" width="3" height="2" />
      </svg>
    </button>
  );
}
