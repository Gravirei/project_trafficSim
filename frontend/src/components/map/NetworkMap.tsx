'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { JunctionDeskView } from '@/components/desk/JunctionDeskView';
import { NetworkMapCanvas } from './NetworkMapCanvas';
import { useNetworkData } from './useNetworkData';
import { alertDetail, alertTitle } from '@/lib/i18n/alertText';
import { useServerText } from '@/lib/i18n/serverText';
import { resolveJunctionParam, withJunctionParam } from '@/lib/network/junctionParam';
import { isOffline, levelOf, queueColour, totalQueue, type LiveJunction } from '@/lib/network/map';

type FilterKey = 'all' | 'jam' | 'alert' | 'ai' | 'off';

const FILTERS: FilterKey[] = ['all', 'jam', 'alert', 'ai', 'off'];

/** How often the relative times in the alert list are refreshed. */
const RELATIVE_REFRESH_MS = 30_000;

function QueueBar({ queue, blocks = 10 }: { queue: number; blocks?: number }) {
  const filled = Math.min(blocks, Math.ceil(queue / 2));
  return (
    <span className={`qbar ${levelOf(queue)}`}>
      {Array.from({ length: blocks }, (_, k) => (
        <i key={k} className={k < filled ? 'f' : undefined} />
      ))}
    </span>
  );
}

export function NetworkMap() {
  const t = useTranslations('map');
  const td = useTranslations('dashboard');
  const format = useFormatter();
  const now = useNow({ updateInterval: RELATIVE_REFRESH_MS });
  const serverText = useServerText();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { junctions, links, alerts, loading } = useNetworkData();
  const search = params.toString();
  const junctionParam = params.get('junction');
  const desk = useMemo(
    () => resolveJunctionParam(junctionParam, junctions),
    [junctionParam, junctions]
  );
  const deskId = desk.id;
  /** A link such as the assistant's asks for the desk with its timing editor open. */
  const timingOpen = params.get('timing') === 'open';
  const pushed = useRef(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [text, setText] = useState('');
  const [listOpen, setListOpen] = useState(true);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const openerRef = useRef<HTMLDivElement | null>(null);

  const live = useMemo(() => junctions.filter((j) => !isOffline(j)), [junctions]);
  const queued = useMemo(() => live.reduce((sum, j) => sum + totalQueue(j), 0), [live]);
  const onGreen = useMemo(() => live.filter((j) => j.interval === 'G').length, [live]);
  const congested = useMemo(
    () => live.reduce((sum, j) => sum + j.queues.filter((q) => q > 12).length, 0),
    [live]
  );

  const matches = useCallback(
    (j: LiveJunction) => {
      const byFilter =
        filter === 'all'
          ? true
          : filter === 'jam'
            ? !isOffline(j) && j.queues.some((q) => q > 12)
            : filter === 'alert'
              ? j.alerts.length > 0
              : filter === 'ai'
                ? j.mode === 'actuated' || j.mode === 'ai'
                : isOffline(j) || j.device?.comms_state !== 'online';
      const query = text.trim().toLowerCase();
      return byFilter && (!query || `${j.code} ${j.name}`.toLowerCase().includes(query));
    },
    [filter, text]
  );

  const rows = useMemo(
    () =>
      junctions.filter(matches).sort((a, b) => {
        const key = (j: LiveJunction) => (isOffline(j) ? -1 : totalQueue(j));
        return key(b) - key(a);
      }),
    [junctions, matches]
  );

  const chosen = useMemo(
    () => junctions.find((j) => j.id === selected) ?? null,
    [junctions, selected]
  );

  const closeDrawer = useCallback(() => {
    setSelected(null);
    openerRef.current?.focus();
  }, []);

  // The desk is URL-driven, so a reload, a shared link and browser Back all
  // land in the same place. `pushed` records that we navigated here from the
  // map, so the back control pops history rather than leaving the app.
  const openDesk = useCallback(
    (id: string) => {
      pushed.current = true;
      router.push(`/app/map?junction=${encodeURIComponent(id)}`);
    },
    [router]
  );

  const dropTiming = useCallback(() => {
    const next = new URLSearchParams(search);
    if (!next.has('timing')) return;
    next.delete('timing');
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  }, [pathname, router, search]);

  const goBack = useCallback(() => {
    if (pushed.current) {
      pushed.current = false;
      router.back();
      return;
    }
    router.push('/app/map');
  }, [router]);

  // A link that carried a code is rewritten to the id, so the address bar,
  // Back and a copied link all name the same junction.
  useEffect(() => {
    if (!desk.byCode || !desk.id) return;
    router.replace(`${pathname}?${withJunctionParam(search, desk.id)}`, { scroll: false });
  }, [desk.byCode, desk.id, pathname, router, search]);

  // `/` focuses the filter. Esc closes the drawer, or leaves the desk when the
  // desk is open — unless the operator is typing in a field.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const el = document.activeElement;
      const typing =
        el instanceof HTMLInputElement ||
        el instanceof HTMLSelectElement ||
        el instanceof HTMLTextAreaElement;
      if (event.key === '/' && !typing && el !== searchRef.current) {
        event.preventDefault();
        searchRef.current?.focus();
      }
      if (event.key !== 'Escape' || typing) return;
      if (deskId) goBack();
      else closeDrawer();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [closeDrawer, deskId, goBack]);

  const serving = chosen ? chosen.phases[chosen.phase] : null;
  const offline = chosen ? isOffline(chosen) : false;
  const limit = chosen
    ? chosen.interval === 'G'
      ? chosen.plan
      : chosen.interval === 'Y'
        ? 3
        : 2
    : 0;
  const explanation = chosen
    ? chosen.mode === 'manual'
      ? t('heldByOperator')
      : chosen.mode === 'fixed'
        ? t('fixedPlan')
        : t('adaptivePlan')
    : '';

  return (
    <div className="relative h-full">
      <div className={deskId ? 'fullmap desk-hidden' : 'fullmap'} aria-hidden={Boolean(deskId)}>
        <div className="map">
          {loading ? (
            <p className="absolute inset-0 grid place-items-center text-[13px] text-faint">
              {t('loading')}
            </p>
          ) : (
            <NetworkMapCanvas
              junctions={junctions}
              links={links}
              embedded={false}
              selected={selected}
              onSelect={setSelected}
              padding={{ top: 90, bottom: 40, left: 340, right: 60 }}
              filter={matches}
              flyToSelected
              visible={!deskId}
              zoomInLabel={t('zoomIn')}
              zoomOutLabel={t('zoomOut')}
            />
          )}
        </div>

        {/* left: junction list */}
        <section
          className={`overlay panel-list ${listOpen ? '' : 'is-collapsed'}`}
          aria-label={t('junctions')}
        >
          <button
            type="button"
            className="panel-h"
            aria-expanded={listOpen}
            aria-controls="junction-list-body"
            onClick={() => setListOpen((open) => !open)}
          >
            <span className="t">{t('junctions')}</span>
            <span className="r">
              {t('ofCount', { shown: rows.length, total: junctions.length })}
            </span>
            <span className="chev" aria-hidden="true">
              {listOpen ? '▾' : '▸'}
            </span>
          </button>
          <div className="panel-body" id="junction-list-body">
            <input
              ref={searchRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={t('filterPlaceholder')}
              aria-label={t('filterLabel')}
              className="mx-2.5 my-2 h-[30px] border-2 border-rule bg-surface-2 px-2 text-[12px] text-ink outline-none"
            />
            <div
              className="flex flex-wrap gap-1.5 border-b-2 border-rule-2 px-2.5 pb-2"
              role="group"
              aria-label={t('showLabel')}
            >
              {FILTERS.map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={filter === key}
                  onClick={() => setFilter(key)}
                  className={`h-6 border-[1.5px] px-2 text-[9.5px] font-bold tracking-[0.1em] uppercase ${
                    filter === key
                      ? 'border-mint-2 bg-mint text-navy-1'
                      : 'border-rule bg-transparent'
                  }`}
                >
                  {t(`filter.${key}`)}
                </button>
              ))}
            </div>
            <div className="rows flex-1 overflow-auto px-2.5">
              {rows.map((j) => {
                const off = isOffline(j);
                const worst = off ? 0 : Math.max(...j.queues);
                return (
                  <div
                    key={j.id}
                    tabIndex={0}
                    role="button"
                    aria-pressed={j.id === selected}
                    className={`r-item clickable ${j.id === selected ? 'bg-surface-2 shadow-[inset_3px_0_0_var(--mint-2)]' : ''}`}
                    style={{ gridTemplateColumns: '44px 1fr 34px' }}
                    onClick={(event) => {
                      openerRef.current = event.currentTarget;
                      setSelected(j.id);
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' && event.key !== ' ') return;
                      event.preventDefault();
                      openerRef.current = event.currentTarget;
                      setSelected(j.id);
                    }}
                  >
                    <span className="code">{j.code}</span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate">{j.name}</span>
                        {j.alerts.some((a) => a.severity === 'critical') && (
                          <span className="sev critical" title={t('criticalAlert')} />
                        )}
                      </div>
                      {off ? (
                        <span className="hot text-[11px]">{t('offlineNoData')}</span>
                      ) : (
                        <QueueBar queue={worst} blocks={12} />
                      )}
                    </div>
                    <span
                      className="px text-right text-[18px]"
                      style={{ color: off ? 'var(--off)' : queueColour(worst) }}
                    >
                      {off ? '—' : totalQueue(j)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* top right: KPIs */}
        <div className="overlay flex gap-2.5" style={{ top: 14, right: 14 }}>
          <div className="float min-w-24 border-2 border-rule bg-surface px-3 py-1.5 shadow-[5px_5px_0_var(--shadow)]">
            <div className="lbl">{t('queued')}</div>
            <div className="px text-[24px] leading-tight">{queued}</div>
          </div>
          <div className="float min-w-24 border-2 border-rule bg-surface px-3 py-1.5 shadow-[5px_5px_0_var(--shadow)]">
            <div className="lbl">{t('onGreen')}</div>
            <div className="px good text-[24px] leading-tight">{onGreen}</div>
          </div>
          <div className="float min-w-24 border-2 border-rule bg-surface px-3 py-1.5 shadow-[5px_5px_0_var(--shadow)]">
            <div className="lbl">{t('congested')}</div>
            <div className="px hot text-[24px] leading-tight">{congested}</div>
          </div>
          <div className="float min-w-24 border-2 border-rule bg-surface px-3 py-1.5 shadow-[5px_5px_0_var(--shadow)]">
            <div className="lbl">{t('alerts')}</div>
            <div className="px warn text-[24px] leading-tight">{alerts.length}</div>
          </div>
        </div>

        {/* right: detail drawer */}
        {chosen && (
          <section
            className="overlay flex w-[330px] flex-col border-2 border-frame bg-surface shadow-[5px_5px_0_var(--shadow)]"
            style={{ top: 80, right: 14, bottom: 14 }}
            aria-label={t('junctionDetail')}
          >
            <div className="flex items-center gap-2.5 bg-frame px-3 py-2 text-white">
              <span className="px text-[20px]">{chosen.code}</span>
              <span className="truncate font-semibold">{chosen.name}</span>
              <button
                type="button"
                aria-label={t('close')}
                onClick={closeDrawer}
                className="ml-auto text-[18px] leading-none"
              >
                ×
              </button>
            </div>
            <div className="grid flex-1 content-start gap-3.5 overflow-auto p-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={`chip ${chosen.mode}`}>{chosen.mode}</span>
                <span className="faint">
                  {chosen.shape} · {td('approaches', { count: chosen.legs })} ·{' '}
                  {format.number(chosen.lat, {
                    minimumFractionDigits: 4,
                    maximumFractionDigits: 4,
                  })}
                  ,{' '}
                  {format.number(chosen.lng, {
                    minimumFractionDigits: 4,
                    maximumFractionDigits: 4,
                  })}
                </span>
              </div>

              {offline ? (
                <div className="grid grid-cols-[auto_1fr] items-center gap-3 border-2 border-rule-2 p-2.5">
                  <div className="grid gap-1 border-2 border-[#3c4a96] bg-[#0d1338] p-1">
                    <i className="block h-3.5 w-3.5 bg-[#232a5e]" />
                    <i className="block h-3.5 w-3.5 bg-[#232a5e]" />
                    <i className="block h-3.5 w-3.5 bg-[#232a5e]" />
                  </div>
                  <div>
                    <div className="hot font-bold">{t('cabinetOffline')}</div>
                    <div className="faint">{t('cabinetOfflineBody')}</div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-[auto_1fr] items-center gap-3 border-2 border-rule-2 p-2.5">
                  <div className="grid gap-1 border-2 border-[#3c4a96] bg-[#0d1338] p-1">
                    <i
                      className="block h-3.5 w-3.5"
                      style={{
                        background: chosen.interval === 'R' ? 'var(--jam)' : '#232a5e',
                      }}
                    />
                    <i
                      className="block h-3.5 w-3.5"
                      style={{
                        background: chosen.interval === 'Y' ? 'var(--busy)' : '#232a5e',
                      }}
                    />
                    <i
                      className="block h-3.5 w-3.5"
                      style={{
                        background: chosen.interval === 'G' ? 'var(--free)' : '#232a5e',
                      }}
                    />
                  </div>
                  <div>
                    <div className="lbl">
                      {t('phaseOf', { phase: chosen.phase + 1, total: chosen.phases.length })}
                    </div>
                    <div className="px text-[22px]">
                      {t(
                        `interval.${chosen.interval === 'G' ? 'green' : chosen.interval === 'Y' ? 'yellow' : 'allRed'}`
                      )}{' '}
                      <span className="mono text-[14px]">
                        {format.number(Math.min(chosen.t, limit), {
                          maximumFractionDigits: 0,
                        })}
                        /{format.number(limit, { maximumFractionDigits: 0 })} {t('unitSeconds')}
                      </span>
                    </div>
                    <div className="faint text-[11.5px]">{explanation}</div>
                  </div>
                </div>
              )}

              {!offline && (
                <div>
                  <div className="lbl mb-1">{t('approachesTitle')}</div>
                  {chosen.queues.map((q, leg) => {
                    const isServing =
                      serving?.moves.some((m) => m[0] === leg) && chosen.interval === 'G';
                    return (
                      <div
                        key={leg}
                        className="grid items-center gap-2 border-b border-rule-2 py-1"
                        style={{ gridTemplateColumns: '52px 1fr 26px' }}
                      >
                        <span className={`mono ${isServing ? 'good' : ''}`}>
                          {chosen.legNames[leg] ?? `L${leg + 1}`}
                          {isServing ? ' ▶' : ''}
                        </span>
                        <QueueBar queue={q} blocks={14} />
                        <span className="mono text-right" style={{ color: queueColour(q) }}>
                          {q}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              <div>
                <div className="lbl mb-1">{t('alertsTitle')}</div>
                {chosen.alerts.length === 0 ? (
                  <div className="faint">{t('noOpenAlerts')}</div>
                ) : (
                  chosen.alerts.map((alert) => (
                    <div key={alert.id} className="flex gap-2 py-1">
                      <span className={`sev ${alert.severity}`} style={{ marginTop: 4 }} />
                      <div>
                        <div>{serverText(alertTitle(alert))}</div>
                        <div className="faint text-[11.5px]">
                          {serverText(alertDetail(alert))} ·{' '}
                          {format.relativeTime(new Date(alert.opened_at), now)}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div>
                <div className="lbl mb-1">{t('cabinet')}</div>
                {chosen.device ? (
                  <div className="mono">
                    <span className={`dot ${chosen.device.comms_state}`} />
                    {chosen.device.cabinet_id} · {chosen.device.comms_state} ·{' '}
                    {chosen.device.power_state} · {chosen.device.firmware}
                  </div>
                ) : (
                  <div className="faint">—</div>
                )}
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn solid flex-1"
                  onClick={() => openDesk(chosen.id)}
                >
                  {t('openDesk')}
                </button>
                <Link className="btn" href={`/app/history?junction_id=${chosen.id}`}>
                  {t('history')}
                </Link>
              </div>
            </div>
          </section>
        )}

        {/* legend */}
        <div className={`overlay legend legend-slide ${listOpen ? '' : 'is-shifted'}`}>
          <div className="grid grid-cols-[auto_auto] gap-x-4 gap-y-1">
            <div className="lbl">{t('legendQueue')}</div>
            <div className="lbl">{t('legendSignal')}</div>
            <div className="row">
              <i className="line" style={{ background: 'var(--free)' }} />
              {t('legendFree')}
            </div>
            <div className="row">
              <i className="sq" style={{ background: 'var(--free)' }} />
              {t('interval.green')}
            </div>
            <div className="row">
              <i className="line" style={{ background: 'var(--busy)' }} />
              {t('legendBusy')}
            </div>
            <div className="row">
              <i className="sq" style={{ background: 'var(--busy)' }} />
              {t('interval.yellow')}
            </div>
            <div className="row">
              <i className="line" style={{ background: 'var(--jam)' }} />
              {t('legendJam')}
            </div>
            <div className="row">
              <i className="sq" style={{ background: 'var(--jam)' }} />
              {t('interval.allRed')}
            </div>
            <div className="row">
              <i className="line" style={{ background: 'var(--off)' }} />
              {t('legendNoData')}
            </div>
            <div className="row">
              <i className="sq" style={{ border: '2px solid var(--jam)' }} />
              {t('criticalAlert')}
            </div>
          </div>
        </div>
      </div>

      {deskId && (
        <div className="desk-overlay">
          <JunctionDeskView
            junctionId={deskId}
            onBack={goBack}
            backLabel={t('backToMap')}
            openTiming={timingOpen}
            onTimingClosed={dropTiming}
          />
        </div>
      )}
    </div>
  );
}
