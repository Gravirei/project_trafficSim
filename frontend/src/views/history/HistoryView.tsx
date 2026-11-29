'use client';

/**
 * History — raw, read-only measurement rows for drill-down.
 * All filters are sent through ApiClient.safeQuery (encoded allowlist) with
 * the JWT in the Authorization header only. No token is stored in the URL,
 * rendered, or logged; server error bodies are never displayed.
 */
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ChartNoAxesCombined, History as HistoryIcon, RefreshCw } from 'lucide-react';
import { JUNCTION_IDS } from '@/lib/sim';
import { ApiError } from '@/lib/api/client';
import type { ApiHistoryResponse } from '@/lib/api/types';
import { useAuth } from '@/components/auth/AuthProvider';
import { useViewController } from '@/hooks/useViewController';
import { NavBack } from '@/components/layout/NavBack';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { Panel, PanelHeader } from '@/components/ui/Panel';
import { Segmented } from '@/components/ui/Segmented';
import s from './history.module.css';

const RANGES = [
  { value: '1h', label: '1H', ms: 60 * 60 * 1000 },
  { value: '24h', label: '24H', ms: 24 * 60 * 60 * 1000 },
  { value: '7d', label: '7D', ms: 7 * 24 * 60 * 60 * 1000 },
] as const;
type HistoryRange = (typeof RANGES)[number]['value'];

const LIMITS: Array<{ value: string; label: string }> = [
  { value: '50', label: '50' },
  { value: '100', label: '100' },
  { value: '200', label: '200' },
];

function fmt(value: number | undefined, digits = 1): string {
  if (value === undefined || !Number.isFinite(value)) return '—';
  return value.toFixed(digits);
}

function clock(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleTimeString();
}

export function HistoryView() {
  const router = useRouter();
  const { api } = useAuth();
  const { showDashboard } = useViewController();

  const [range, setRange] = useState<HistoryRange>('1h');
  const [junctionId, setJunctionId] = useState('');
  const [limit, setLimit] = useState('100');
  const [page, setPage] = useState(1);
  const [refreshKey, setRefreshKey] = useState(0);
  const [result, setResult] = useState<ApiHistoryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // State changes caused by the operator, not by the effect itself.
  const beginFetch = useCallback(() => {
    setLoading(true);
    setError(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Small safety margin so the server never sees a range beyond retention.
    const ms = RANGES.find((r) => r.value === range)?.ms ?? 3600_000;
    const from = new Date(Date.now() - (ms - 60_000)).toISOString();

    api
      .getHistory({ junctionId: junctionId || undefined, limit: Number(limit), page, from })
      .then((res) => {
        if (cancelled) return;
        setResult(res);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setResult(null);
        const status = err instanceof ApiError ? err.status : 0;
        setError(
          status === 401 || status === 403
            ? 'Session expired. Sign in again to view history.'
            : 'History unavailable. Try again in a moment.',
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [api, junctionId, limit, page, range, refreshKey]);

  const refresh = useCallback(() => {
    beginFetch();
    setRefreshKey((k) => k + 1);
  }, [beginFetch]);
  const changeRange = useCallback(
    (v: HistoryRange) => {
      beginFetch();
      setRange(v);
      setPage(1);
    },
    [beginFetch],
  );

  return (
    <div className={s.view}>
      <header className={s.topbar}>
        <NavBack className={s.tbBtn} ariaLabel="Go back" fallback={showDashboard} />
        <span className={s.title}>
          GREENWAVE · <b>HISTORY</b>
        </span>
        <span className={s.spacer} />
        <button className={s.tbBtn} type="button" onClick={refresh} aria-label="Refresh history">
          <RefreshCw size={12} strokeWidth={2} /> REFRESH
        </button>
        <button
          className={s.tbBtn}
          type="button"
          onClick={() => router.push('/analytics')}
          aria-label="Open analytics"
        >
          <ChartNoAxesCombined size={12} strokeWidth={2} /> ANALYTICS
        </button>
        <ThemeToggle />
      </header>

      <main className={s.main}>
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
                    setPage(1);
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
                  options={RANGES.map(({ value, label }) => ({ value, label }))}
                  value={range}
                  onChange={changeRange}
                  ariaLabel="History time range"
                />
                <Segmented
                  options={LIMITS}
                  value={limit}
                  onChange={(v) => {
                    beginFetch();
                    setLimit(v);
                    setPage(1);
                  }}
                  ariaLabel="Rows per page"
                />
              </div>
            }
          >
            <HistoryIcon size={14} strokeWidth={2} /> RAW SNAPSHOT LOG
          </PanelHeader>
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead>
                <tr>
                  <th>TIME</th>
                  <th>SITE</th>
                  <th>SIM T</th>
                  <th>PHASE</th>
                  <th>INT</th>
                  <th>QUEUE MAX/AVG</th>
                  <th>WAIT AVG/MAX</th>
                  <th>SERVED</th>
                  <th>FLAGS</th>
                </tr>
              </thead>
              <tbody>
                {(result?.data ?? []).map((row) => (
                  <tr key={row.id}>
                    <td className={s.strong}>{clock(row.recorded_at)}</td>
                    <td>{row.junction_id.toUpperCase()}</td>
                    <td>{fmt(row.sim_t, 0)}s</td>
                    <td>{row.phase}</td>
                    <td>{row.interval}</td>
                    <td>
                      {fmt(row.queue_max, 0)} / {fmt(row.queue_avg)}
                    </td>
                    <td>
                      {fmt(row.wait_avg)}s / {fmt(row.wait_max)}s
                    </td>
                    <td>{fmt(row.served, 0)}</td>
                    <td>
                      {row.ped_active && <span className={`${s.flag} ${s.flagOn}`}>PED</span>}
                      {row.preempt_active && <span className={`${s.flag} ${s.flagOn}`}>PREEMPT</span>}
                      {!row.ped_active && !row.preempt_active && <span className={s.flag}>—</span>}
                    </td>
                  </tr>
                ))}
                {loading && (result?.data ?? []).length === 0 && (
                  <tr>
                    <td colSpan={9} className={s.hint}>
                      LOADING…
                    </td>
                  </tr>
                )}
                {!loading && (result?.data ?? []).length === 0 && (
                  <tr>
                    <td colSpan={9} className={s.hint}>
                      NO SAMPLES IN THIS RANGE. OPEN A DESK TO START THE FEED.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className={s.pager}>
            <button
              className={s.tbBtn}
              type="button"
              disabled={page === 1}
              onClick={() => {
                beginFetch();
                setPage((p) => Math.max(1, p - 1));
              }}
              aria-label="Previous page"
            >
              PREV
            </button>
            <button
              className={s.tbBtn}
              type="button"
              disabled={!result?.meta.hasMore}
              onClick={() => {
                beginFetch();
                setPage((p) => p + 1);
              }}
              aria-label="Next page"
            >
              NEXT
            </button>
            <span className={s.pagerInfo}>
              PAGE {page} · {result?.meta.count ?? 0} ROWS · 7 DAY RETENTION
            </span>
          </div>
        </Panel>
      </main>
    </div>
  );
}
