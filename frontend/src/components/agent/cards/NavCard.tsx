'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useServerText } from '@/lib/i18n/serverText';
import type { ApiText } from '@/lib/api/types';
import { levelLabel, levelOf } from './levels';

/**
 * The navigation card: the assistant built a link, the person decides whether
 * to follow it. It opens by itself after a moment unless they stay.
 *
 * The page's title arrives as a message key with its parameters, so the card
 * names the page in the reader's language. So does the optional note, which
 * says when the server had to round what was asked for — a window the page
 * does not offer, for instance — to the nearest one it does.
 */

const OPEN_AFTER_MS = 2400;

export function NavCard({
  title,
  path,
  href,
  note,
  onToast,
}: {
  title: ApiText;
  path: string;
  href: string;
  note?: ApiText;
  onToast: (message: string) => void;
}) {
  const router = useRouter();
  const t = useTranslations('agent');
  const serverText = useServerText();
  const [stayed, setStayed] = useState(false);
  const [going, setGoing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const level = levelOf(0);

  useEffect(() => {
    if (stayed) return;
    timer.current = setTimeout(() => {
      setGoing(true);
      router.push(href);
    }, OPEN_AFTER_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [href, router, stayed]);

  return (
    <section className="axc-card axc-nav" role="region" aria-labelledby="axc-nav-title">
      <div className="axc-ch">
        <span className={`risk ${level.className}`}>{levelLabel(t, 0)}</span>
        <b id="axc-nav-title">{t('nav.openPage')}</b>
      </div>

      <div className="axc-cb">
        <span className="axc-ico" aria-hidden="true">
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          >
            <path d="M2 3h12v10H2zM2 6h12" />
          </svg>
        </span>
        <div>
          <div style={{ fontWeight: 600 }}>{serverText(title)}</div>
          <div className="axc-path">{path}</div>
        </div>
      </div>

      {note && <div className="axc-note">{serverText(note)}</div>}

      <div className={`axc-bar ${stayed ? '' : 'go'}`} aria-hidden="true">
        <i />
      </div>

      <div className="axc-cf">
        <button
          type="button"
          className="btn solid"
          onClick={() => {
            if (timer.current) clearTimeout(timer.current);
            setGoing(true);
            router.push(href);
          }}
        >
          {t('nav.openNow')}
        </button>
        <button
          type="button"
          className="btn ghost"
          onClick={() => {
            if (timer.current) clearTimeout(timer.current);
            setStayed(true);
            onToast(t('toast.staying'));
          }}
        >
          {t('nav.stayHere')}
        </button>
        <span className="sp" />
        <span className="hint">
          {going ? t('nav.opening') : stayed ? t('nav.staying') : t('nav.opensSoon')}
        </span>
      </div>
    </section>
  );
}
