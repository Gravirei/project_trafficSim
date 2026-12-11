'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { JunctionDeskView } from '@/components/desk/JunctionDeskView';
import { NetworkMapCanvas } from '@/components/map/NetworkMapCanvas';
import { useNetworkData } from '@/components/map/useNetworkData';
import { Sparkline } from './Sparkline';
import { alertDetail, alertTitle } from '@/lib/i18n/alertText';
import { useServerText } from '@/lib/i18n/serverText';
import { resolveJunctionParam, withJunctionParam } from '@/lib/network/junctionParam';
import { isOffline, levelOf, queueColour, totalQueue, type LiveJunction } from '@/lib/network/map';

const HISTORY_SAMPLE_MS = 30_000;
const HISTORY_POINTS = 60;
/** How often the relative times in the alert list are refreshed. */
const RELATIVE_REFRESH_MS = 30_000;
const INTERVAL_LABEL: Record<string, string> = { G: 'green', Y: 'yellow', R: 'allRed' };
const MODE_ORDER = ['actuated', 'ai', 'fixed', 'manual'] as const;
const MODE_COLOUR: Record<string, string> = {
  actuated: 'var(--free)',
  ai: 'var(--pink)',
  fixed: 'var(--off)',
  manual: 'var(--busy)',
};

/** Square queue meter, one block per two cars. */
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

export function DashboardView() {
  const t = useTranslations('dashboard');
  const tm = useTranslations('map');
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
  const pushed = useRef(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [queueHistory, setQueueHistory] = useState<number[]>([]);
  const [waitHistory, setWaitHistory] = useState<number[]>([]);
  const mapSection = useRef<HTMLElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [resizeToken, setResizeToken] = useState(0);

  const live = useMemo(() => junctions.filter((j) => !isOffline(j)), [junctions]);
  const queued = useMemo(() => live.reduce((sum, j) => sum + totalQueue(j), 0), [live]);
  const onGreen = useMemo(() => live.filter((j) => j.interval === 'G').length, [live]);
  const critical = useMemo(() => alerts.filter((a) => a.severity === 'critical').length, [alerts]);
  const offline = junctions.length - live.length;
  const degraded = useMemo(
    () => junctions.filter((j) => j.device?.comms_state === 'degraded').length,
    [junctions]
  );
  const adaptive = useMemo(
    () => junctions.filter((j) => j.mode === 'actuated' || j.mode === 'ai').length,
    [junctions]
  );

  // The served-weighted mean: a junction that has served nobody must not drag
  // the average down.
  const avgWait = useMemo(() => {
    const served = live.reduce((sum, j) => sum + j.served, 0);
    if (served === 0) return 0;
    return live.reduce((sum, j) => sum + j.waitAvg * j.served, 0) / served;
  }, [live]);

  useEffect(() => {
    if (live.length === 0) return;
    const sample = () => {
      setQueueHistory((prev) => [...prev.slice(-(HISTORY_POINTS - 1)), queued]);
      setWaitHistory((prev) => [...prev.slice(-(HISTORY_POINTS - 1)), avgWait]);
    };
    const timer = setInterval(sample, HISTORY_SAMPLE_MS);
    return () => clearInterval(timer);
  }, [queued, avgWait, live.length]);

  const congested = useMemo(
    () =>
      live
        .flatMap((j) => j.queues.map((q, leg) => ({ junction: j, leg, q })))
        .sort((a, b) => b.q - a.q)
        .slice(0, 8),
    [live]
  );

  const modeCounts = useMemo(
    () =>
      MODE_ORDER.map((mode) => [mode, junctions.filter((j) => j.mode === mode).length] as const),
    [junctions]
  );

  const deviceIssues = useMemo(
    () =>
      junctions.filter(
        (j) => j.device && (j.device.comms_state !== 'online' || j.device.power_state !== 'mains')
      ),
    [junctions]
  );

  const tableRows = useMemo(
    () =>
      [...junctions].sort((a, b) => {
        const key = (j: LiveJunction) => (isOffline(j) ? Infinity : totalQueue(j));
        return key(b) - key(a);
      }),
    [junctions]
  );

  const chosen = useMemo(
    () => junctions.find((j) => j.id === selected) ?? null,
    [junctions, selected]
  );

  // Full screen is a layout mode, not the Fullscreen API: the console sidebar
  // and the window's title bar stay, the canvas grows to fill the page, and the
  // panels below are pushed out of the viewport but stay reachable by scrolling.
  useEffect(() => {
    if (!expanded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpanded(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [expanded]);

  // The map keeps its centre and zoom; it only needs re-measuring.
  useEffect(() => {
    setResizeToken((n) => n + 1);
  }, [expanded]);

  const select = useCallback((id: string | null) => {
    setSelected(id);
    if (id) {
      mapSection.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, []);

  // The desk is URL-driven, so a reload, a shared link and browser Back all
  // land in the same place. `pushed` records that we navigated here from the
  // dashboard, so the back control pops history rather than leaving the app.
  const openDesk = useCallback(
    (id: string) => {
      pushed.current = true;
      router.push(`/app?junction=${encodeURIComponent(id)}`);
    },
    [router]
  );

  const goBack = useCallback(() => {
    if (pushed.current) {
      pushed.current = false;
      router.back();
      return;
    }
    router.push('/app');
  }, [router]);

  // A link that carried a code is rewritten to the id, so the address bar,
  // Back and a copied link all name the same junction.
  useEffect(() => {
    if (!desk.byCode || !desk.id) return;
    router.replace(`${pathname}?${withJunctionParam(search, desk.id)}`, { scroll: false });
  }, [desk.byCode, desk.id, pathname, router, search]);

  // Esc leaves the desk, unless the operator is typing in a field.
  useEffect(() => {
    if (!deskId) return;
    const onKey = (event: KeyboardEvent) => {
      const el = document.activeElement;
      const typing =
        el instanceof HTMLInputElement ||
        el instanceof HTMLSelectElement ||
        el instanceof HTMLTextAreaElement;
      if (event.key === 'Escape' && !typing) goBack();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [deskId, goBack]);

  const legend = [
    { colour: 'var(--free)', label: t('legendFree') },
    { colour: 'var(--busy)', label: t('legendBusy') },
    { colour: 'var(--jam)', label: t('legendJam') },
    { colour: 'var(--off)', label: t('legendOff') },
  ];

  return (
    <div className="relative h-full">
      <div
        className={
          deskId
            ? 'desk-hidden h-full overflow-y-auto px-5 pt-5 pb-10'
            : 'h-full overflow-y-auto px-5 pt-5 pb-10'
        }
        aria-hidden={Boolean(deskId)}
      >
        {/* 1 — network map */}
        <section
          className="win"
          style={{ height: expanded ? 'calc(100vh - 20px)' : 'min(62vh, 640px)', minHeight: 420 }}
          ref={mapSection}
        >
          <div className="win-bar">
            <span>
              {t('mapTitle')} / {t('live')}
            </span>
            <span className="opacity-80">· {t('junctionCount', { count: junctions.length })}</span>
            <span className="r">
              <Link href="/app/map">{t('openFullMap')}</Link>
              <span className="sq">
                <i />
                <i />
                <i />
              </span>
            </span>
          </div>
          <div className="map">
            {loading ? (
              <p className="absolute inset-0 grid place-items-center text-[13px] text-faint">
                {t('loading')}
              </p>
            ) : (
              <NetworkMapCanvas
                junctions={junctions}
                links={links}
                embedded
                selected={selected}
                onSelect={setSelected}
                padding={60}
                visible={!deskId}
                cooperativeGestures={!expanded}
                resizeToken={resizeToken}
                zoomInLabel={tm('zoomIn')}
                zoomOutLabel={tm('zoomOut')}
                fullscreen={{
                  active: expanded,
                  label: expanded ? t('exitFullScreen') : t('fullScreen'),
                  onToggle: () => setExpanded((v) => !v),
                }}
              />
            )}

            <div className="overlay" style={{ top: 12, left: 12, display: 'flex', gap: 10 }}>
              <div className="border-2 border-rule bg-surface px-2.5 py-1.5 shadow-[4px_4px_0_var(--shadow)]">
                <div className="lbl">{t('queued')}</div>
                <div className="px text-[22px] leading-none">{queued}</div>
              </div>
              <div className="border-2 border-rule bg-surface px-2.5 py-1.5 shadow-[4px_4px_0_var(--shadow)]">
                <div className="lbl">{t('onGreen')}</div>
                <div className="px text-[22px] leading-none">{onGreen}</div>
              </div>
              <div className="border-2 border-rule bg-surface px-2.5 py-1.5 shadow-[4px_4px_0_var(--shadow)]">
                <div className="lbl">{t('critical')}</div>
                <div className="px hot text-[22px] leading-none">{critical}</div>
              </div>
            </div>

            <div className="overlay legend" style={{ left: 12, bottom: 12 }}>
              <div className="lbl">{t('legendQueue')}</div>
              {legend.map((row) => (
                <div className="row" key={row.label}>
                  <i className="line" style={{ background: row.colour }} />
                  {row.label}
                </div>
              ))}
            </div>

            {chosen && (
              <div
                className="overlay w-[270px] border-2 border-frame bg-surface shadow-[5px_5px_0_var(--shadow)]"
                style={{ top: 12, right: 56 }}
                role="dialog"
                aria-label={t('junctionDetail')}
              >
                <div className="flex items-center gap-2 bg-frame px-2.5 py-1.5 text-[11px] font-bold tracking-[0.08em] text-white">
                  <span className="mono">{chosen.code}</span>
                  <span className="truncate">{chosen.name}</span>
                  <button
                    type="button"
                    aria-label={t('close')}
                    onClick={() => setSelected(null)}
                    className="ml-auto text-[14px] leading-none"
                  >
                    ×
                  </button>
                </div>
                <div className="grid gap-2 p-2.5">
                  <div className="flex items-center gap-1.5">
                    <span className={`chip ${chosen.mode}`}>{chosen.mode}</span>
                    <span className="faint">
                      {chosen.shape} · {t('approaches', { count: chosen.legs })}
                    </span>
                  </div>
                  {isOffline(chosen) ? (
                    <div className="hot">{t('popOffline')}</div>
                  ) : (
                    chosen.queues.map((q, leg) => (
                      <div
                        key={leg}
                        className="grid items-center gap-2"
                        style={{ gridTemplateColumns: '44px 1fr 24px' }}
                      >
                        <span className="mono faint">{chosen.legNames[leg] ?? `L${leg + 1}`}</span>
                        <QueueBar queue={q} />
                        <span className="mono text-right">{q}</span>
                      </div>
                    ))
                  )}
                  {chosen.alerts.length > 0 && (
                    <div className="hot text-[12px]">
                      {t('openAlertCount', { count: chosen.alerts.length })}
                    </div>
                  )}
                  <button type="button" className="btn solid" onClick={() => openDesk(chosen.id)}>
                    {t('openDesk')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* 2 — KPI strip */}
        <section className="kpis mt-5" aria-label={t('summary')}>
          <div className="kpi">
            <div className="lbl">{t('kpiOnline')}</div>
            <div className="v">
              {junctions.length - offline}
              <small>/{junctions.length}</small>
            </div>
            <div className="s">
              <b className="hot">{t('offlineCount', { count: offline })}</b> ·{' '}
              <b className="warn">{t('degradedCount', { count: degraded })}</b>
            </div>
          </div>
          <div className="kpi">
            <div className="lbl">{t('kpiQueued')}</div>
            <div className="v">{format.number(queued)}</div>
            <div className="s">{t('kpiLast30')}</div>
            <Sparkline data={queueHistory} color="#3fcfb6" />
          </div>
          <div className="kpi">
            <div className="lbl">{t('kpiAvgWait')}</div>
            <div className="v">
              {format.number(avgWait, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
              <small>{t('unitSeconds')}</small>
            </div>
            <div className="s">{t('kpiAvgWaitSub')}</div>
            <Sparkline data={waitHistory} color="#f2c14b" />
          </div>
          <div className="kpi">
            <div className="lbl">{t('kpiOnGreen')}</div>
            <div className="v">
              {onGreen}
              <small>/{live.length}</small>
            </div>
            <div className="s">{t('kpiOnGreenSub')}</div>
          </div>
          <div className="kpi alarm">
            <div className="lbl">{t('kpiAlerts')}</div>
            <div className="v">{alerts.length}</div>
            <div className="s">
              <b className="hot">{t('criticalCount', { count: critical })}</b> ·{' '}
              {t('warningCount', { count: alerts.length - critical })}
            </div>
          </div>
          <div className="kpi">
            <div className="lbl">{t('kpiAdaptive')}</div>
            <div className="v">
              {adaptive}
              <small>/{junctions.length}</small>
            </div>
            <div className="s">{t('kpiAdaptiveSub')}</div>
          </div>
        </section>

        {/* 3 — three panels */}
        <div className="mt-3 grid gap-3 lg:grid-cols-[1.1fr_1.2fr_0.9fr]">
          <section className="panel" aria-label={t('panelCongested')}>
            <div className="panel-h">
              <span className="t">{t('panelCongested')}</span>
              <span className="r">{t('live')}</span>
            </div>
            <div className="panel-b rows">
              {congested.length === 0 && <p className="faint text-[12px]">{t('noData')}</p>}
              {congested.map(({ junction, leg, q }) => (
                <div
                  key={`${junction.id}-${leg}`}
                  className="r-item clickable"
                  onClick={() => select(junction.id)}
                >
                  <span className="code">{junction.code}</span>
                  <div className="min-w-0">
                    <div className="truncate">
                      {junction.name}{' '}
                      <span className="faint">
                        · {t('approach', { name: junction.legNames[leg] ?? `L${leg + 1}` })}
                      </span>
                    </div>
                    <QueueBar queue={q} blocks={14} />
                  </div>
                  <span className="px text-[20px]" style={{ color: queueColour(q) }}>
                    {q}
                  </span>
                </div>
              ))}
            </div>
          </section>

          <section className="panel" aria-label={t('panelAlerts')}>
            <div className="panel-h">
              <span className="t">{t('panelAlerts')}</span>
              <span className="r">
                <span>{t('openCount', { count: alerts.length })}</span>
                <Link className="btn ghost h-6" href="/app/alerts">
                  {t('all')}
                </Link>
              </span>
            </div>
            <div className="panel-b rows">
              {alerts.length === 0 && <p className="faint text-[12px]">{t('noAlerts')}</p>}
              {alerts.slice(0, 9).map((alert) => (
                <div
                  key={alert.id}
                  className="r-item clickable"
                  onClick={() => select(alert.junction_id)}
                >
                  <span className="code">
                    {junctions.find((j) => j.id === alert.junction_id)?.code ?? '—'}
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className={`sev ${alert.severity}`} title={alert.severity} />
                      <span className="truncate">{serverText(alertTitle(alert))}</span>
                    </div>
                    <div className="faint truncate text-[11.5px]">
                      {serverText(alertDetail(alert))}
                    </div>
                  </div>
                  <span className="faint mono">
                    {format.relativeTime(new Date(alert.opened_at), now)}
                  </span>
                </div>
              ))}
            </div>
          </section>

          <section className="panel" aria-label={t('panelModes')}>
            <div className="panel-h">
              <span className="t">{t('panelModes')}</span>
            </div>
            <div className="panel-b">
              <div className="grid gap-2">
                {modeCounts.map(([mode, count]) => (
                  <div
                    key={mode}
                    className="grid items-center gap-2 text-[11.5px]"
                    style={{ gridTemplateColumns: '70px 1fr 26px' }}
                  >
                    <span className={`chip ${mode} text-center`}>{mode}</span>
                    <span className="h-2.5 border border-rule-2 bg-surface-2">
                      <i
                        className="block h-full"
                        style={{
                          width: `${junctions.length ? (count / junctions.length) * 100 : 0}%`,
                          background: MODE_COLOUR[mode],
                        }}
                      />
                    </span>
                    <span className="mono text-right">{count}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="panel-h border-t-2 border-rule-2">
              <span className="t">{t('panelDevices')}</span>
            </div>
            <div className="panel-b">
              <div className="mb-2.5 grid grid-cols-3 gap-2">
                <div className="border-2 border-rule-2 px-2 py-1.5">
                  <div className="lbl">{t('devOnline')}</div>
                  <div className="px good text-[24px] leading-tight">
                    {junctions.filter((j) => j.device?.comms_state === 'online').length}
                  </div>
                </div>
                <div className="border-2 border-rule-2 px-2 py-1.5">
                  <div className="lbl">{t('devIssues')}</div>
                  <div className="px hot text-[24px] leading-tight">{offline + degraded}</div>
                </div>
                <div className="border-2 border-rule-2 px-2 py-1.5">
                  <div className="lbl">{t('devBattery')}</div>
                  <div className="px warn text-[24px] leading-tight">
                    {junctions.filter((j) => j.device?.power_state === 'battery').length}
                  </div>
                </div>
              </div>
              <div className="rows">
                {deviceIssues.map((j) => (
                  <div key={j.id} className="r-item clickable" onClick={() => select(j.id)}>
                    <span className="code">{j.code}</span>
                    <span className="truncate">
                      <span className={`dot ${j.device!.comms_state}`} />
                      {j.device!.cabinet_id} · {j.device!.comms_state}
                      {j.device!.power_state === 'battery' ? ` · ${t('battery')}` : ''}
                    </span>
                    <span className="faint mono">{j.device!.firmware}</span>
                  </div>
                ))}
              </div>
            </div>
          </section>
        </div>

        {/* 4 — junctions table */}
        <section className="panel mt-5" aria-label={t('tableTitle')}>
          <div className="panel-h">
            <span className="t">{t('tableTitle')}</span>
            <span className="r">{t('tableSorted', { count: junctions.length })}</span>
          </div>
          <div className="max-h-[360px] overflow-auto">
            <table className="dense">
              <thead>
                <tr>
                  <th>{t('colJunction')}</th>
                  <th>{t('colRoad')}</th>
                  <th>{t('colMode')}</th>
                  <th>{t('colSignal')}</th>
                  <th>{t('colQueue')}</th>
                  <th>{t('colTotal')}</th>
                  <th>{t('colCabinet')}</th>
                  <th>{t('colComms')}</th>
                  <th>{t('colPower')}</th>
                  <th>{t('colFirmware')}</th>
                </tr>
              </thead>
              <tbody>
                {tableRows.map((j) => {
                  const off = isOffline(j);
                  return (
                    <tr key={j.id} className="clickable" onClick={() => select(j.id)}>
                      <td>
                        <span className="code">{j.code}</span>
                      </td>
                      <td>{j.name}</td>
                      <td>
                        <span className={`chip ${j.mode}`}>{j.mode}</span>
                      </td>
                      <td>
                        {off ? (
                          <span className="faint">—</span>
                        ) : (
                          <>
                            <span
                              className="dot"
                              style={{
                                background:
                                  j.interval === 'G'
                                    ? 'var(--free)'
                                    : j.interval === 'Y'
                                      ? 'var(--busy)'
                                      : 'var(--jam)',
                              }}
                            />
                            {t('phaseSignal', {
                              phase: j.phase + 1,
                              interval: t(INTERVAL_LABEL[j.interval] ?? 'allRed'),
                            })}
                          </>
                        )}
                      </td>
                      <td>
                        {off ? (
                          <span className="faint">{t('noData')}</span>
                        ) : (
                          j.queues.map((q, leg) => (
                            <span
                              key={leg}
                              className="mono inline-block w-[26px]"
                              style={{ color: queueColour(q) }}
                            >
                              {q}
                            </span>
                          ))
                        )}
                      </td>
                      <td className="mono">{off ? '—' : totalQueue(j)}</td>
                      <td className="mono">{j.device?.cabinet_id ?? '—'}</td>
                      <td>
                        <span className={`dot ${j.device?.comms_state ?? ''}`} />
                        {j.device?.comms_state ?? '—'}
                      </td>
                      <td>{j.device?.power_state ?? '—'}</td>
                      <td className="mono faint">{j.device?.firmware ?? ''}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {deskId && (
        <div className="desk-overlay">
          <JunctionDeskView junctionId={deskId} onBack={goBack} backLabel={t('backToDashboard')} />
        </div>
      )}
    </div>
  );
}
