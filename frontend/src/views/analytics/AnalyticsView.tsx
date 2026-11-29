'use client';

/**
 * Analytics — performance KPIs computed from authenticated desk snapshots.
 * Reads only through the shared ApiClient (JWT is attached in the header by
 * the client closure); this view never reads, stores, or renders the token,
 * and never renders raw server error bodies.
 */
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ChartNoAxesCombined, History as HistoryIcon, RefreshCw } from 'lucide-react';
import { JUNCTION_IDS } from '@/lib/sim';
import { ApiError } from '@/lib/api/client';
import type { AnalyticsWindow, ApiAnalyticsPoint, ApiAnalyticsSummary } from '@/lib/api/types';
import { useAuth } from '@/components/auth/AuthProvider';
import { useViewController } from '@/hooks/useViewController';
import { NavBack } from '@/components/layout/NavBack';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { Panel, PanelHeader, Block } from '@/components/ui/Panel';
import { Segmented } from '@/components/ui/Segmented';
import s from './analytics.module.css';

const WINDOWS: Array<{ value: AnalyticsWindow; label: string }> = [
  { value: '15m', label: '15M' },
  { value: '1h', label: '1H' },
  { value: '24h', label: '24H' },
  { value: '7d', label: '7D' },
];

function fmt(value: number | undefined | null, digits = 1): string {
  if (value === undefined || value === null || !Number.isFinite(value)) return '—';
  return value.toFixed(digits);
}

/** Plain SVG chart: values are numbers from our own API, rendered as text/paths. */
function TrendChart({ points }: { points: ApiAnalyticsPoint[] }) {
  const data = points.slice(-160);
  if (data.length === 0) {
    return <div className={s.hint}>NO SAMPLES YET — OPEN A DESK TO START THE METRICS FEED.</div>;
  }

  const values = data.map((p) => p.peakQueue);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(1, max - min);
  const step = data.length > 1 ? 600 / (data.length - 1) : 0;
  const coords = data.map(
    (p, i) => `${(i * step).toFixed(1)},${(150 - ((p.peakQueue - min) / span) * 130).toFixed(1)}`,
  );

  return (
    <>
      <svg
        className={s.chart}
        viewBox="0 0 600 160"
        preserveAspectRatio="none"
        role="img"
        aria-label="Peak queue over the selected window"
      >
        <line x1="0" y1="20" x2="600" y2="20" stroke="var(--line)" strokeWidth="1" />
        <line x1="0" y1="85" x2="600" y2="85" stroke="var(--line)" strokeWidth="1" />
        <line x1="0" y1="150" x2="600" y2="150" stroke="var(--line)" strokeWidth="1" />
        <polyline
          points={coords.join(' ')}
          fill="none"
          stroke="var(--amber)"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className={s.chartCap}>
        PEAK QUEUE · {min.toFixed(0)}–{max.toFixed(0)} VEH · {data.length} BUCKETS
      </div>
    </>
  );
}

export function AnalyticsView() {
  const router = useRouter();
  const { api } = useAuth();
  const { showDashboard } = useViewController();

  const [window, setWindow] = useState<AnalyticsWindow>('1h');
  const [junctionId, setJunctionId] = useState('');
  const [summary, setSummary] = useState<ApiAnalyticsSummary | null>(null);
  const [series, setSeries] = useState<ApiAnalyticsPoint[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  // State changes caused by the operator, not by the effect itself.
  const beginFetch = useCallback(() => {
    setLoading(true);
    setError(null);
  }, []);

  useEffect(() => {
    let cancelled = false;

    Promise.all([
      api.getAnalyticsSummary(window, junctionId || undefined),
      api.getAnalyticsSeries(window, '15', junctionId || undefined),
    ])
      .then(([nextSummary, nextSeries]) => {
        if (cancelled) return;
        setSummary(nextSummary);
        setSeries(nextSeries);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setSummary(null);
        setSeries([]);
        // Do not surface err.message / err.body — server internals stay server-side.
        const status = err instanceof ApiError ? err.status : 0;
        setError(
          status === 401 || status === 403
            ? 'Session expired. Sign in again to view analytics.'
            : 'Analytics unavailable. Try again in a moment.',
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [api, window, junctionId, refreshKey]);

  const refresh = useCallback(() => {
    beginFetch();
    setRefreshKey((k) => k + 1);
  }, [beginFetch]);
  const kpis = [
    { label: 'AVG WAIT', value: fmt(summary?.avgWait), unit: 's' },
    { label: 'P95 QUEUE', value: fmt(summary?.p95Queue, 0), unit: 'veh' },
    { label: 'PEAK QUEUE', value: fmt(summary?.peakQueue, 0), unit: 'veh' },
    { label: 'SAMPLES', value: fmt(summary?.samples, 0), unit: '' },
    { label: 'SERVED', value: fmt(summary?.served, 0), unit: 'veh' },
    { label: 'PREEMPTS', value: fmt(summary?.preempts, 0), unit: '' },
    { label: 'PED CALLS', value: fmt(summary?.pedCalls, 0), unit: '' },
  ];

  return (
    <div className={s.view}>
      <header className={s.topbar}>
        <NavBack className={s.tbBtn} ariaLabel="Go back" fallback={showDashboard} />
        <span className={s.title}>
          GREENWAVE · <b>ANALYTICS</b>
        </span>
        <span className={s.spacer} />
        <button className={s.tbBtn} type="button" onClick={refresh} aria-label="Refresh analytics">
          <RefreshCw size={12} strokeWidth={2} /> REFRESH
        </button>
        <button
          className={s.tbBtn}
          type="button"
          onClick={() => router.push('/history')}
          aria-label="Open raw history"
        >
          <HistoryIcon size={12} strokeWidth={2} /> HISTORY
        </button>
        <button
          className={s.tbBtn}
          type="button"
          onClick={() => router.push('/dashboard')}
          aria-label="Open operations dashboard"
        >
          <ChartNoAxesCombined size={12} strokeWidth={2} /> DASHBOARD
        </button>
        <ThemeToggle />
      </header>

      <main className={s.main}>
        <div className={s.col}>
          {error && <div className={s.error} role="alert">{error}</div>}

          <Panel>
            <PanelHeader
              right={
                <div className={s.filters}>
                  <span className={s.filterLabel}>SITE</span>
                  <select
                    className={s.select}
                    value={junctionId}
                    onChange={(e) => {
                      beginFetch();
                      setJunctionId(e.target.value);
                    }}
                    aria-label="Filter by site"
                  >
                    <option value="">ALL SITES</option>
                    {JUNCTION_IDS.map((id) => (
                      <option key={id} value={id}>
                        {id.toUpperCase()}
                      </option>
                    ))}
                  </select>
                  <Segmented
                    options={WINDOWS}
                    value={window}
                    onChange={(v) => {
                      beginFetch();
                      setWindow(v);
                    }}
                    ariaLabel="Analytics time window"
                  />
                </div>
              }
            >
              PERFORMANCE KPIs
            </PanelHeader>
            <Block>
              <div className={s.kpis}>
                {kpis.map((k) => (
                  <div className={s.kpi} key={k.label}>
                    <div className={s.kLabel}>{k.label}</div>
                    <div className={s.kValue}>
                      {loading && summary === null ? '—' : k.value}
                      {k.unit && <span className={s.kUnit}>{k.unit}</span>}
                    </div>
                  </div>
                ))}
              </div>
              <TrendChart points={series} />
            </Block>
          </Panel>

          <Panel>
            <PanelHeader right={<ChartNoAxesCombined size={14} strokeWidth={2} />}>
              SITE BREAKDOWN
            </PanelHeader>
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead>
                  <tr>
                    <th>SITE</th>
                    <th>SAMPLES</th>
                    <th>AVG WAIT</th>
                    <th>P95 QUEUE</th>
                    <th>PEAK</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {(summary?.byJunction ?? []).map((row) => (
                    <tr key={row.junctionId}>
                      <td className={s.strong}>{row.junctionId.toUpperCase()}</td>
                      <td>{fmt(row.samples, 0)}</td>
                      <td>{fmt(row.avgWait)}s</td>
                      <td className={row.p95Queue > 8 ? s.warn : undefined}>
                        {fmt(row.p95Queue, 0)}
                      </td>
                      <td>{fmt(row.peakQueue, 0)}</td>
                      <td>
                        <button
                          className={s.openBtn}
                          type="button"
                          onClick={() => router.push(`/desk/${row.junctionId}`)}
                          aria-label={`Open desk for ${row.junctionId}`}
                        >
                          OPEN →
                        </button>
                      </td>
                    </tr>
                  ))}
                  {(summary?.byJunction ?? []).length === 0 && (
                    <tr>
                      <td colSpan={6} className={s.hint}>
                        NO SITE DATA IN THIS WINDOW.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </Panel>
        </div>

        <div className={s.col}>
          <Panel>
            <PanelHeader right={<HistoryIcon size={14} strokeWidth={2} />}>HOW IT IS MEASURED</PanelHeader>
            <Block>
              <div className={s.hint}>
                KPIs are aggregated from validated snapshots posted by each desk every five
                seconds. P95 is the 95th-percentile queue length, so a single spike cannot hide
                behind an average. PREEMPTS and PED CALLS come from the server event log.
                <br />
                <br />
                Raw samples are available in HISTORY; both screens use the same authenticated
                read-only API and never expose operator credentials.
              </div>
            </Block>
          </Panel>
        </div>
      </main>
    </div>
  );
}
