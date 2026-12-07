'use client';

import { useTranslations } from 'next-intl';
import {
  useAppearance,
  type Accent,
  type ThemeMode,
} from '@/components/appearance/AppearanceProvider';

const MODES: ThemeMode[] = ['dark', 'light'];
const ACCENTS: Accent[] = ['cobalt', 'cyan', 'violet'];

const SWATCH: Record<Accent, string> = {
  cobalt: '#3b82f6',
  cyan: '#22d3ee',
  violet: '#a78bfa',
};

export function AppearanceMenu() {
  const t = useTranslations('theme');
  const { mode, accent, setMode, setAccent } = useAppearance();

  return (
    <div className="flex items-center gap-4">
      <div className="flex items-center gap-2.5">
        {MODES.map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => setMode(m)}
            aria-pressed={mode === m}
            className={`text-[12px] transition-colors ${
              mode === m ? 'text-fg' : 'text-faint hover:text-fg'
            }`}
          >
            {t(m)}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-2" role="group" aria-label={t('accent')}>
        {ACCENTS.map((a) => (
          <button
            key={a}
            type="button"
            onClick={() => setAccent(a)}
            aria-pressed={accent === a}
            aria-label={t(a)}
            title={t(a)}
            className={`h-3.5 w-3.5 rounded-full transition-transform ${
              accent === a ? 'scale-125' : 'opacity-45 hover:opacity-80'
            }`}
            style={{ background: SWATCH[a] }}
          />
        ))}
      </div>
    </div>
  );
}
