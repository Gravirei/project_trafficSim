'use client';

import { Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import { useServerText } from '@/lib/i18n/serverText';
import { resolveJunctionParam, type JunctionRef } from '@/lib/network/junctionParam';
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
 *
 * The card reports what happened rather than what the page is doing now. It
 * waits, it opens, and then it says whether the page arrived; once it has
 * opened it stays opened, so a person who has moved on reads a record rather
 * than a live indicator.
 */

const OPEN_AFTER_MS = 2400;
const ARRIVE_AFTER_MS = 5000;

/**
 * waiting → opening → opened | failed, and the two that never opened: stayed,
 * and already, for a card that appeared on the page it names.
 */
type Phase = 'waiting' | 'opening' | 'opened' | 'failed' | 'stayed' | 'already';

interface Target {
  path: string;
  params: Array<[string, string]>;
}

/** The link, split into the path and the query it names. */
function targetOf(href: string): Target | null {
  try {
    const url = new URL(href, 'http://localhost');
    return { path: url.pathname, params: [...url.searchParams] };
  } catch {
    // A link no browser can parse is one this card can never arrive at.
    return null;
  }
}

/**
 * Whether the page the person is on is the one the link names. Every parameter
 * the link carries has to be there with the same value; whatever the page
 * added on its own does not matter. `junction` is compared resolved, so a link
 * that carried the code an operator reads still matches the id the page writes
 * back into the URL.
 *
 * `edit` is the one parameter a page consumes: the timing page takes it out of
 * the URL once the editor is open, so a link that asked for it has arrived
 * when the URL no longer carries it — but only after the card has pushed.
 */
function onTarget(
  pathname: string,
  search: string,
  target: Target | null,
  junctions: readonly JunctionRef[],
  pushed = false
): boolean {
  if (!target || target.path !== pathname) return false;
  const here = new URLSearchParams(search);
  return target.params.every(([key, value]) => {
    const current = here.get(key);
    if (key === 'junction') {
      return (
        resolveJunctionParam(value, junctions).id === resolveJunctionParam(current, junctions).id
      );
    }
    if (pushed && key === 'edit' && current === null) return true;
    return current === value;
  });
}

/**
 * Reports the query string. It sits inside its own Suspense boundary, as the
 * console's junction watcher does: `useSearchParams` may only be called below
 * one, and the panel that draws these cards may be prerendered.
 */
function QueryWatcher({ onChange }: { onChange: (search: string) => void }) {
  const params = useSearchParams();
  const search = params.toString();

  useEffect(() => {
    onChange(search);
  }, [onChange, search]);

  return null;
}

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
  const pathname = usePathname();
  const t = useTranslations('agent');
  const serverText = useServerText();
  const { api } = useSession();
  const titleId = useId();
  const level = levelOf(0);

  const [phase, setPhase] = useState<Phase>('waiting');
  /** The query string, once the watcher below has reported it. */
  const [search, setSearch] = useState<string | null>(null);
  const [junctions, setJunctions] = useState<readonly JunctionRef[]>([]);
  /** Counts the pushes, so a second one starts the wait again. */
  const [pushes, setPushes] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const target = useMemo(() => targetOf(href), [href]);
  const namesJunction = target?.params.some(([key]) => key === 'junction') ?? false;

  // The junction list, and only for a link that names one: a code in the link
  // and the id the page writes back are the same junction.
  useEffect(() => {
    if (!namesJunction) return;
    let cancelled = false;
    api
      .getJunctions()
      .then((rows) => {
        if (!cancelled) setJunctions(rows);
      })
      .catch(() => {
        // Without the list the values are compared as they are, which still
        // catches a link that carried the id.
      });
    return () => {
      cancelled = true;
    };
  }, [api, namesJunction]);

  const go = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setPhase('opening');
    setPushes((count) => count + 1);
    router.push(href);
  }, [href, router]);

  // It opens by itself after a moment, unless the person stays or is already
  // on the page the link names.
  useEffect(() => {
    if (phase !== 'waiting') return;
    timer.current = setTimeout(go, OPEN_AFTER_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [go, phase]);

  const here = search !== null && onTarget(pathname, search, target, junctions);
  const arrived = search !== null && onTarget(pathname, search, target, junctions, true);

  // Arrival, latched: the card describes what happened, so a page the person
  // has since left does not take the line back.
  useEffect(() => {
    if (!arrived) return;
    if (phase === 'opening') setPhase('opened');
  }, [arrived, phase]);

  useEffect(() => {
    if (!here) return;
    if (phase === 'waiting') setPhase('already');
  }, [here, phase]);

  // The page never arrived.
  useEffect(() => {
    if (phase !== 'opening') return;
    const id = setTimeout(() => setPhase('failed'), ARRIVE_AFTER_MS);
    return () => clearTimeout(id);
  }, [phase, pushes]);

  const stay = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setPhase('stayed');
    onToast(t('toast.staying'));
  };

  const opened = phase === 'opened';
  const already = phase === 'already';
  const settled = opened || already;

  const status = opened
    ? t('nav.opened')
    : already
      ? t('nav.alreadyHere')
      : phase === 'opening'
        ? t('nav.opening')
        : phase === 'failed'
          ? t('nav.failed')
          : phase === 'stayed'
            ? t('nav.staying')
            : t('nav.opensSoon');

  const bar = phase === 'waiting' || phase === 'opening' ? 'go' : settled ? 'full' : '';

  return (
    <section className="axc-card axc-nav" role="region" aria-labelledby={titleId}>
      <div className="axc-ch">
        <span className={`risk ${level.className}`}>{levelLabel(t, 0)}</span>
        <b id={titleId}>{t('nav.openPage')}</b>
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

      <div className={`axc-bar ${bar}`} aria-hidden="true">
        <i />
      </div>

      <div className="axc-cf">
        {!already && (
          <button type="button" className={opened ? 'btn ghost' : 'btn solid'} onClick={go}>
            {opened ? t('nav.openAgain') : t('nav.openNow')}
          </button>
        )}
        {(phase === 'waiting' || phase === 'failed') && (
          <button type="button" className="btn ghost" onClick={stay}>
            {t('nav.stayHere')}
          </button>
        )}
        <span className="sp" />
        <span className={settled ? 'hint ok' : 'hint'}>{status}</span>
      </div>

      <Suspense fallback={null}>
        <QueryWatcher onChange={setSearch} />
      </Suspense>
    </section>
  );
}
