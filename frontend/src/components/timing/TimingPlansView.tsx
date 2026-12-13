'use client';

import { useCallback, useMemo, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useLocale, useNow, useTranslations } from 'next-intl';
import { LayoutGrid, List, Search } from 'lucide-react';
import { useSession } from '@/components/auth/SessionProvider';
import { needsAttention, TimingCard, TimingRow } from './TimingCard';
import { useTimingOverview } from './useTimingOverview';

type Sort = 'attention' | 'load' | 'code';
type View = 'cards' | 'compact';

interface Filters {
  q: string;
  zone: string;
  mode: string;
  need: boolean;
  sort: Sort;
  view: View;
}

const SORTS: Sort[] = ['attention', 'load', 'code'];
const VIEWS: View[] = ['cards', 'compact'];
const MODES = ['all', 'actuated', 'fixed', 'ai'] as const;

function readFilters(params: { get(name: string): string | null }): Filters {
  const sort = params.get('sort');
  const view = params.get('view');
  return {
    q: params.get('q') ?? '',
    zone: params.get('zone') ?? 'all',
    mode: params.get('mode') ?? 'all',
    need: params.get('need') === '1',
    sort: SORTS.includes(sort as Sort) ? (sort as Sort) : 'attention',
    view: VIEWS.includes(view as View) ? (view as View) : 'cards',
  };
}

/** What the empty state offers: every filter back to what the page started with. */
const NO_FILTERS: Pick<Filters, 'q' | 'zone' | 'mode' | 'need'> = {
  q: '',
  zone: 'all',
  mode: 'all',
  need: false,
};

export function TimingPlansView() {
  const t = useTranslations('timing.list');
  const tDesk = useTranslations('desk');
  const locale = useLocale();
  const { status, session } = useSession();
  const pathname = usePathname();
  const params = useSearchParams();
  const search = params.toString();
  const [filters, setFilters] = useState<Filters>(() => readFilters(params));
  const { rows, loading, error, reload } = useTimingOverview(status === 'ready');

  const all = useMemo(() => rows ?? [], [rows]);
  const zones = useMemo(() => [...new Set(all.map((row) => row.zone))].sort(), [all]);
  const attention = useMemo(() => all.filter(needsAttention).length, [all]);
  const now = useNow().getTime();

  /** Every filter lives in the URL, so a link or a step back reopens this view. */
  const update = useCallback(
    (patch: Partial<Filters>) => {
      const next = { ...filters, ...patch };
      setFilters(next);
      const query = new URLSearchParams();
      if (next.q) query.set('q', next.q);
      if (next.zone !== 'all') query.set('zone', next.zone);
      if (next.mode !== 'all') query.set('mode', next.mode);
      if (next.need) query.set('need', '1');
      if (next.sort !== 'attention') query.set('sort', next.sort);
      if (next.view !== 'cards') query.set('view', next.view);
      const search = query.toString();
      window.history.replaceState(null, '', search ? `${pathname}?${search}` : pathname);
    },
    [filters, pathname]
  );

  const visible = useMemo(() => {
    const q = filters.q.trim().toLowerCase();
    return all
      .filter(
        (row) =>
          (!q || row.code.toLowerCase().includes(q) || row.name.toLowerCase().includes(q)) &&
          (filters.zone === 'all' || row.zone === filters.zone) &&
          (filters.mode === 'all' || row.mode === filters.mode) &&
          (!filters.need || needsAttention(row))
      )
      .sort((a, b) => {
        if (filters.sort === 'load') return b.busiest.load - a.busiest.load;
        if (filters.sort === 'code') return a.code.localeCompare(b.code);
        return (
          (needsAttention(b) ? 1 : 0) - (needsAttention(a) ? 1 : 0) ||
          b.busiest.load - a.busiest.load
        );
      });
  }, [all, filters]);

  const groups = useMemo(() => {
    const names = filters.zone === 'all' ? zones : [filters.zone];
    return names
      .map((zone) => ({ zone, rows: visible.filter((row) => row.zone === zone) }))
      .filter((group) => group.rows.length > 0);
  }, [filters.zone, visible, zones]);

  const admin = session?.user.role === 'ADMIN';
  const zoneList = new Intl.ListFormat(locale, { style: 'short', type: 'conjunction' }).format(
    zones
  );
  const who = admin
    ? t('whoAll', { count: all.length })
    : t('whoYours', { count: all.length, zones: zoneList });
  const rights = admin
    ? t('rightsAdmin')
    : all.some((row) => row.canEdit)
      ? t('rightsMaintainer')
      : t('rightsReadOnly');

  return (
    <div className="content tp-list">
      <div className="pagehead">
        <div>
          <div className="crumb">{t('crumb')}</div>
          <h1>{t('heading')}</h1>
        </div>
      </div>

      <div className="tp-hello">
        <div className="tp-who">{who}</div>
        <div className="tp-hint">{rights}</div>
      </div>

      <div className="tp-bar">
        <label className="tp-search">
          <Search className="tp-icon" aria-hidden="true" />
          <input
            value={filters.q}
            onChange={(event) => update({ q: event.target.value })}
            placeholder={t('search')}
            aria-label={t('searchLabel')}
          />
        </label>
        <button
          type="button"
          className="tp-need"
          aria-pressed={filters.need}
          onClick={() => update({ need: !filters.need })}
        >
          <i aria-hidden="true" />
          {t('needsAttention')}
          <b>{attention}</b>
        </button>
        <div className="seg" role="group" aria-label={t('zoneLabel')}>
          <button
            type="button"
            aria-pressed={filters.zone === 'all'}
            onClick={() => update({ zone: 'all' })}
          >
            {t('zoneAll')}
          </button>
          {zones.map((zone) => (
            <button
              key={zone}
              type="button"
              aria-pressed={filters.zone === zone}
              onClick={() => update({ zone })}
            >
              {zone}
            </button>
          ))}
        </div>
        <div className="seg" role="group" aria-label={t('modeLabel')}>
          {MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={filters.mode === mode}
              onClick={() => update({ mode })}
            >
              {mode === 'all' ? t('modeAny') : tDesk(`mode.${mode}`)}
            </button>
          ))}
        </div>
        <span className="tp-sp" />
        <label className="tp-sort">
          {t('sortLabel')}
          <select
            value={filters.sort}
            onChange={(event) => update({ sort: event.target.value as Sort })}
          >
            <option value="attention">{t('sortAttention')}</option>
            <option value="load">{t('sortLoad')}</option>
            <option value="code">{t('sortCode')}</option>
          </select>
        </label>
        <div className="seg" role="group" aria-label={t('viewLabel')}>
          <button
            type="button"
            aria-pressed={filters.view === 'cards'}
            onClick={() => update({ view: 'cards' })}
            title={t('viewCards')}
          >
            <LayoutGrid className="tp-icon" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-pressed={filters.view === 'compact'}
            onClick={() => update({ view: 'compact' })}
            title={t('viewCompact')}
          >
            <List className="tp-icon" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="tp-legend">
        <span>
          <i style={{ background: 'var(--mint-2)' }} aria-hidden="true" />
          {t('legendUnder')}
        </span>
        <span>
          <i style={{ background: '#f2c14b' }} aria-hidden="true" />
          {t('legendNear')}
        </span>
        <span>
          <i style={{ background: 'var(--pink-2)' }} aria-hidden="true" />
          {t('legendOver')}
        </span>
        <span className="tp-hint">{t('legendNote')}</span>
      </div>

      {error !== null ? (
        <div className="tp-state" role="alert">
          <span>{error || t('requestFailed')}</span>
          <button type="button" className="tp-link" onClick={reload}>
            {t('retry')}
          </button>
        </div>
      ) : rows === null ? (
        loading ? (
          <>
            <div className="tp-state" role="status">
              <span>{t('loading')}</span>
            </div>
            <div className="tp-cards" aria-hidden="true">
              {[0, 1, 2, 3, 4, 5].map((n) => (
                <div className="tp-card tp-skeleton" key={n} />
              ))}
            </div>
          </>
        ) : null
      ) : visible.length === 0 ? (
        <div className="tp-state">
          <span>{t('empty')}</span>
          <button type="button" className="tp-link" onClick={() => update(NO_FILTERS)}>
            {t('clearFilters')}
          </button>
        </div>
      ) : filters.view === 'cards' ? (
        groups.map((group) => {
          const waiting = group.rows.filter(needsAttention).length;
          return (
            <section className="tp-zone" key={group.zone}>
              <header className="tp-zh">
                <span className="tp-zname">{group.zone}</span>
                <span className="tp-zmeta">
                  <span>{t('zoneCount', { count: group.rows.length })}</span>
                  {waiting > 0 ? <b>{t('zoneNeeds', { count: waiting })}</b> : null}
                </span>
                <span className="tp-zline" />
              </header>
              <div className="tp-cards">
                {group.rows.map((row) => (
                  <TimingCard key={row.id} row={row} now={now} search={search} />
                ))}
              </div>
            </section>
          );
        })
      ) : (
        <div className="tp-table">
          {visible.map((row) => (
            <TimingRow key={row.id} row={row} now={now} search={search} />
          ))}
        </div>
      )}
    </div>
  );
}
