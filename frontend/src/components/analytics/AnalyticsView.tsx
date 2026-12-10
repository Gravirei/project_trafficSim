'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ChartConfiguration } from 'chart.js';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useSession } from '@/components/auth/SessionProvider';
import { ChartCanvas } from '@/components/charts/ChartCanvas';
import { annotationsPlugin, type AnnotationLine } from '@/components/charts/annotations';
import { MODE_COLORS, alpha, type ChartColors } from '@/components/charts/theme';
import { Sparkline } from '@/components/dashboard/Sparkline';
import { fmtDay, fmtHour, num, pct } from '@/lib/format';
import type {
  AnalyticsWindow,
  ApiAnalyticsDistributions,
  ApiAnalyticsHeatmap,
  ApiAnalyticsKpis,
  ApiAnalyticsTrendResponse,
  ApiAlertsByHour,
  ApiJunction,
  ApiJunctionStat,
  ControlMode,
} from '@/lib/api/types';
import { AnalyticsHeatmap } from './AnalyticsHeatmap';
import {
  AlertsByHourChart,
  JunctionRankingChart,
  ModeWaitChart,
  QueueHistogramChart,
  QueueVsWaitChart,
  type RankKey,
} from './AnalyticsCharts';
import { downloadCsv, trendCsv, type TrendMetric } from './csv';
import { buildInsights } from './insights';
import { usePanel, type Panel } from './usePanel';

const RANGES: Array<{ key: AnalyticsWindow; label: string }> = [
  { key: '1h', label: '1 h' },
  { key: '6h', label: '6 h' },
  { key: '24h', label: '24 h' },
  { key: '7d', label: '7 d' },
];

const ALL_MODES: ControlMode[] = ['actuated', 'ai', 'fixed', 'manual'];

const METRICS: Array<{ key: TrendMetric; label: string; unit: string; color: string }> = [
  { key: 'avgWait', label: 'Avg wait', unit: 's', color: '#f2c14b' },
  { key: 'avgQueue', label: 'Avg queue', unit: 'veh', color: '#3fcfb6' },
  { key: 'throughput', label: 'Throughput', unit: 'veh/h', color: '#8fa2ff' },
  { key: 'peakQueue', label: 'Peak queue', unit: 'veh', color: '#e2588f' },
];

const CHART_TYPES: Array<{ key: 'line' | 'area' | 'bar'; label: string }> = [
  { key: 'line', label: 'Line' },
  { key: 'area', label: 'Area' },
  { key: 'bar', label: 'Bars' },
];

const RANKS: Array<{ key: RankKey; label: string }> = [
  { key: 'avgWait', label: 'Wait' },
  { key: 'p95Queue', label: 'P95 queue' },
  { key: 'avgQueue', label: 'Avg queue' },
];

function isMode(value: string): value is ControlMode {
  return (ALL_MODES as string[]).includes(value);
}

function isWindow(value: string | null): value is AnalyticsWindow {
  return RANGES.some((r) => r.key === value);
}

function isMetric(value: string | null): value is TrendMetric {
  return METRICS.some((m) => m.key === value);
}

function isChartType(value: string | null): value is 'line' | 'area' | 'bar' {
  return CHART_TYPES.some((c) => c.key === value);
}

function isRank(value: string | null): value is RankKey {
  return RANKS.some((r) => r.key === value);
}

/** Loading, empty and error states for one panel; a failure stays in its panel. */
function PanelBody<T>({
  panel,
  empty,
  children,
}: {
  panel: Panel<T>;
  empty: boolean;
  children: React.ReactNode;
}) {
  if (panel.error) {
    return (
      <div className="empty">
        <p>{panel.error}</p>
        <button type="button" className="btn ghost" onClick={panel.reload}>
          Retry
        </button>
      </div>
    );
  }
  if (panel.loading && !panel.data) return <div className="skeleton" />;
  if (empty) return <div className="empty">No data in this window</div>;
  return <>{children}</>;
}

function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  small,
}: {
  label: string;
  options: Array<{ key: T; label: string }>;
  value: T;
  onChange: (key: T) => void;
  small?: boolean;
}) {
  return (
    <div className={`seg${small ? ' sm' : ''}`} role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.key}
          type="button"
          aria-pressed={option.key === value}
          onClick={() => onChange(option.key)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function KpiCard({
  label,
  value,
  unit,
  delta,
  goodDirection,
  note,
  spark,
  sparkColor,
  title,
}: {
  label: string;
  value: string;
  unit: string;
  delta?: number;
  goodDirection?: 'up' | 'down';
  note?: string;
  spark?: number[];
  sparkColor?: string;
  title?: string;
}) {
  const showDelta = delta !== undefined && Number.isFinite(delta);
  const isGood = showDelta && delta < 0 === (goodDirection === 'down');
  return (
    <div className="kpi" title={title}>
      <div className="lbl">{label}</div>
      <div className="v">
        {value}
        <small> {unit}</small>
      </div>
      <div className="s">
        {showDelta && (
          <span className={`delta ${isGood ? 'good' : 'bad'}`}>
            {delta < 0 ? '▼' : '▲'} {Math.abs(delta).toFixed(0)}%
          </span>
        )}
        <span className="faint">{showDelta ? '2nd half vs 1st half' : (note ?? '')}</span>
      </div>
      {spark && spark.length > 1 && (
        <Sparkline className="spark" data={spark} color={sparkColor ?? '#8fa2ff'} />
      )}
    </div>
  );
}

export function AnalyticsView() {
  const { api, status } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const ready = status === 'ready';

  const [junctions, setJunctions] = useState<ApiJunction[]>([]);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!ready) return;
    api
      .getJunctions()
      .then((rows) => setJunctions([...rows].sort((a, b) => a.code.localeCompare(b.code))))
      .catch(() => setJunctions([]));
  }, [api, ready]);

  // Every filter lives in the URL, so a copied link reopens the same view.
  const rangeParam = params.get('range');
  const metricParam = params.get('metric');
  const typeParam = params.get('type');
  const rankParam = params.get('rank');
  const range = isWindow(rangeParam) ? rangeParam : '24h';
  const junctionId = params.get('junction') ?? '';
  const selectedModes = useMemo(() => {
    const raw = params.get('modes');
    if (!raw) return ALL_MODES;
    const list = raw.split(',').filter(isMode);
    return list.length > 0 ? list : ALL_MODES;
  }, [params]);
  const eventsOnCharts = params.get('events') !== '0';
  const metric = isMetric(metricParam) ? metricParam : 'avgWait';
  const chartType = isChartType(typeParam) ? typeParam : 'line';
  const rankBy = isRank(rankParam) ? rankParam : 'avgWait';

  const setParam = useCallback(
    (key: string, value: string | null) => {
      const next = new URLSearchParams(params.toString());
      if (value === null || value === '') next.delete(key);
      else next.set(key, value);
      const query = next.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [params, pathname, router]
  );

  const toggleMode = useCallback(
    (mode: ControlMode) => {
      const on = selectedModes.includes(mode);
      // The last mode cannot be turned off: an empty filter is not a view.
      if (on && selectedModes.length === 1) return;
      const next = on ? selectedModes.filter((m) => m !== mode) : [...selectedModes, mode];
      setParam('modes', next.length === ALL_MODES.length ? null : next.join(','));
    },
    [selectedModes, setParam]
  );

  const focusJunction = useCallback((id: string) => setParam('junction', id || null), [setParam]);

  const filter = useMemo(
    () => ({
      window: range,
      junctionId: junctionId || undefined,
      modes: selectedModes.length === ALL_MODES.length ? undefined : selectedModes,
    }),
    [range, junctionId, selectedModes]
  );
  // The heatmap keeps every junction on screen, so it ignores the junction
  // filter and only outlines the focused row.
  const heatFilter = useMemo(() => ({ window: range, modes: filter.modes }), [range, filter.modes]);

  const loadKpis = useCallback(() => api.getAnalyticsKpis(filter), [api, filter]);
  const loadTrend = useCallback(() => api.getAnalyticsTrend(filter), [api, filter]);
  const loadHeat = useCallback(() => api.getAnalyticsHeatmap(heatFilter), [api, heatFilter]);
  const loadDist = useCallback(() => api.getAnalyticsDistributions(filter), [api, filter]);
  const loadJunctions = useCallback(() => api.getAnalyticsJunctions(filter), [api, filter]);
  const loadAlerts = useCallback(
    () => api.getAnalyticsAlerts(range, junctionId || undefined),
    [api, range, junctionId]
  );

  const kpis = usePanel<ApiAnalyticsKpis>(loadKpis, ready);
  const trend = usePanel<ApiAnalyticsTrendResponse>(loadTrend, ready);
  const heat = usePanel<ApiAnalyticsHeatmap>(loadHeat, ready);
  const dist = usePanel<ApiAnalyticsDistributions>(loadDist, ready);
  const junctionStats = usePanel<ApiJunctionStat[]>(loadJunctions, ready);
  const alerts = usePanel<ApiAlertsByHour>(loadAlerts, ready);

  const trendData = trend.data?.data;
  // Memoised because every chart and every insight is built from it: a fresh
  // array each render would rebuild every chart on every render.
  const points = useMemo(() => trendData?.points ?? [], [trendData]);
  const bucketMinutes = trend.data?.meta.bucketMinutes ?? 60;

  const halves = useMemo(() => {
    const half = Math.floor(points.length / 2);
    if (half < 1) return null;
    const first = points.slice(0, half);
    const second = points.slice(half);
    const mean = (rows: typeof points, key: TrendMetric) =>
      rows.reduce((sum, row) => sum + row[key], 0) / rows.length;
    // A change from nothing to something is not a percentage, so a first half
    // of zero reports no change rather than a fabricated one.
    const change = (key: TrendMetric) => {
      const base = mean(first, key);
      return base > 0 ? pct(mean(second, key), base) : undefined;
    };
    return {
      avgWait: change('avgWait'),
      avgQueue: change('avgQueue'),
      throughput: change('throughput'),
    };
  }, [points]);

  const annotations = useMemo<AnnotationLine[]>(() => {
    if (!eventsOnCharts || points.length === 0 || !trendData) return [];
    const bucketMs = bucketMinutes * 60_000;
    const first = Date.parse(points[0].t);
    const lines: AnnotationLine[] = [];

    for (const release of trendData.annotations.releases) {
      const at = Date.parse(release.at);
      if (at < first) continue;
      const index = points.findIndex(
        (p, i) => i === points.length - 1 || Date.parse(points[i + 1].t) > at
      );
      if (index < 0) continue;
      lines.push({
        index,
        frac: (at - Date.parse(points[index].t)) / bucketMs,
        label: release.label,
        color: '#3fcfb6',
      });
    }

    for (const restart of trendData.annotations.restarts) {
      const at = Date.parse(restart);
      if (at < first) continue;
      const index = points.findIndex(
        (p, i) => i === points.length - 1 || Date.parse(points[i + 1].t) > at
      );
      if (index < 0) continue;
      lines.push({
        index,
        frac: (at - Date.parse(points[index].t)) / bucketMs,
        tick: true,
        color: '#8a93c9',
      });
    }
    return lines;
  }, [eventsOnCharts, points, trendData, bucketMinutes]);

  const metricMeta = METRICS.find((m) => m.key === metric) ?? METRICS[0];

  const trendBuild = useCallback(
    (c: ChartColors): ChartConfiguration => ({
      type: chartType === 'bar' ? 'bar' : 'line',
      data: {
        labels: points.map((p) => fmtHour(p.t)),
        datasets: [
          {
            label: `${metricMeta.label} (${metricMeta.unit})`,
            data: points.map((p) => p[metric]),
            borderColor: metricMeta.color,
            backgroundColor:
              chartType === 'bar' ? alpha(metricMeta.color, 0.75) : alpha(metricMeta.color, 0.16),
            fill: chartType === 'area',
            tension: 0.25,
            borderWidth: 2,
            pointRadius: 2.5,
            pointHoverRadius: 5,
            spanGaps: false,
          },
        ],
      },
      options: {
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          gwAnnotations: { lines: annotations },
          tooltip: {
            callbacks: {
              title: (items) => `${fmtDay(points[items[0].dataIndex].t)} ${items[0].label}`,
              label: (item) => ` ${metricMeta.label}: ${item.formattedValue} ${metricMeta.unit}`,
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 12 },
          },
          y: {
            beginAtZero: true,
            grid: { color: c.rule2 },
            title: { display: true, text: metricMeta.unit },
          },
        },
      },
      plugins: [annotationsPlugin],
    }),
    [points, metric, metricMeta, chartType, annotations]
  );

  const insights = useMemo(
    () =>
      buildInsights({
        points,
        bucketMinutes,
        junctions: junctionStats.data ?? [],
        alerts: alerts.data ?? { hours: [], rules: [], total: 0 },
        modeWait: dist.data?.modeWait ?? [],
        releases: trendData?.annotations.releases ?? [],
        restarts: trendData?.annotations.restarts ?? [],
        selectedJunctionId: junctionId || null,
      }),
    [points, bucketMinutes, junctionStats.data, alerts.data, dist.data, trendData, junctionId]
  );

  const modeShares = useMemo(() => {
    const rows = kpis.data?.modes ?? [];
    const total = rows.reduce((sum, row) => sum + row.samples, 0);
    return total > 0 ? { rows, total } : null;
  }, [kpis.data]);

  const alertsPerBucket = useMemo(() => {
    const data = alerts.data;
    if (!data) return [];
    return data.hours.map((_, i) =>
      data.rules.reduce((sum, rule) => sum + (rule.counts[i] ?? 0), 0)
    );
  }, [alerts.data]);

  const selectedJunction = junctions.find((j) => j.id === junctionId);

  return (
    <div className="content">
      <div className="pagehead">
        <div>
          <div className="crumb">Operations · Rajshahi network</div>
          <h1>Analytics</h1>
        </div>
      </div>

      <section className="filterbar" aria-label="Filters">
        <Segmented
          label="Time range"
          options={RANGES}
          value={range}
          onChange={(key) => setParam('range', key)}
        />
        <label className="fld">
          <span className="lbl">Junction</span>
          <select value={junctionId} onChange={(e) => setParam('junction', e.target.value)}>
            <option value="">All {junctions.length || 28} junctions</option>
            {junctions.map((j) => (
              <option key={j.id} value={j.id}>
                {j.code} · {j.name}
              </option>
            ))}
          </select>
        </label>
        <div className="chips" role="group" aria-label="Control mode">
          {ALL_MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              className="chip-tog"
              aria-pressed={selectedModes.includes(mode)}
              onClick={() => toggleMode(mode)}
            >
              <i style={{ background: MODE_COLORS[mode] }} />
              {mode}
            </button>
          ))}
        </div>
        <label className="tog">
          <input
            type="checkbox"
            checked={eventsOnCharts}
            onChange={(e) => setParam('events', e.target.checked ? null : '0')}
          />
          Events on charts
        </label>
        <span className="sp" />
        <button
          type="button"
          className="btn ghost"
          onClick={() => {
            void navigator.clipboard?.writeText(window.location.href);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
        >
          {copied ? 'Link copied' : 'Copy link'}
        </button>
        <button
          type="button"
          className="btn"
          disabled={points.length === 0}
          onClick={() => downloadCsv(`greenwave-trend-${range}.csv`, trendCsv(points))}
        >
          Export CSV
        </button>
      </section>

      <section className="kpis" aria-label="Key figures">
        <PanelBody panel={kpis} empty={!kpis.data || kpis.data.samples === 0}>
          {kpis.data && (
            <>
              <KpiCard
                label="Avg wait"
                value={
                  kpis.data.avgWait < 100
                    ? kpis.data.avgWait.toFixed(1)
                    : num(Math.round(kpis.data.avgWait))
                }
                unit="s"
                delta={halves?.avgWait}
                goodDirection="down"
                spark={points.map((p) => p.avgWait)}
                sparkColor={METRICS[0].color}
              />
              <KpiCard
                label="Avg queue"
                value={kpis.data.avgQueue.toFixed(1)}
                unit="veh"
                delta={halves?.avgQueue}
                goodDirection="down"
                spark={points.map((p) => p.avgQueue)}
                sparkColor={METRICS[1].color}
              />
              <KpiCard
                label="P95 queue"
                value={kpis.data.p95Queue.toFixed(1)}
                unit="veh"
                note={selectedJunction ? selectedJunction.code : 'network'}
                spark={points.map((p) => p.peakQueue)}
                sparkColor={METRICS[3].color}
              />
              <KpiCard
                label="Throughput"
                value={num(Math.round(kpis.data.throughput))}
                unit="veh/h"
                delta={halves?.throughput}
                goodDirection="up"
                spark={points.map((p) => p.throughput)}
                sparkColor={METRICS[2].color}
              />
              <KpiCard
                label="Alerts opened"
                value={num(alerts.data?.total ?? 0)}
                unit=""
                note={selectedJunction ? selectedJunction.code : 'network'}
                spark={alertsPerBucket}
                sparkColor="#8fa2ff"
              />
              <div className="kpi">
                <div className="lbl">Control modes</div>
                <div className="v">
                  {modeShares?.rows.length ?? 0}
                  <small> in use</small>
                </div>
                <div className="stack">
                  {modeShares?.rows.map((row) => (
                    <i
                      key={row.mode}
                      title={`${row.mode} ${((row.samples / modeShares.total) * 100).toFixed(1)}%`}
                      style={{
                        width: `${Math.max(1.5, (row.samples / modeShares.total) * 100)}%`,
                        background: MODE_COLORS[row.mode] ?? '#8a93c9',
                      }}
                    />
                  ))}
                </div>
                <div className="s faint">
                  {modeShares?.rows
                    .map(
                      (row) =>
                        `${row.mode} ${((row.samples / modeShares.total) * 100).toFixed(
                          row.samples / modeShares.total < 0.01 ? 2 : 0
                        )}%`
                    )
                    .join(' · ')}
                </div>
              </div>
            </>
          )}
        </PanelBody>
      </section>

      <div className="gridrow r-2-1">
        <section className="panel" aria-label="Trend">
          <div className="panel-h">
            <span className="t">Trend</span>
            <Segmented
              label="Metric"
              small
              options={METRICS.map((m) => ({ key: m.key, label: m.label }))}
              value={metric}
              onChange={(key) => setParam('metric', key)}
            />
            <span className="r">
              <Segmented
                label="Chart type"
                small
                options={CHART_TYPES}
                value={chartType}
                onChange={(key) => setParam('type', key)}
              />
            </span>
          </div>
          <div className="panel-b">
            <PanelBody panel={trend} empty={points.length === 0}>
              <div className="chartbox h300">
                <ChartCanvas build={trendBuild} ariaLabel={`${metricMeta.label} over time`} />
              </div>
              <div className="note-line">
                {selectedJunction ? `${selectedJunction.code} · ` : 'Network-wide · '}
                {points.length} buckets of {bucketMinutes} min
                {eventsOnCharts && (
                  <>
                    {' · '}
                    <span style={{ color: '#8a93c9' }}>▮</span> backend restart ·{' '}
                    <span style={{ color: '#3fcfb6' }}>▮</span> controller change
                  </>
                )}
              </div>
            </PanelBody>
          </div>
        </section>

        <section className="panel" aria-label="Insights">
          <div className="panel-h">
            <span className="t">Insights</span>
            <span className="r">auto-generated</span>
          </div>
          <div className="panel-b insights">
            {insights.length === 0 ? (
              <div className="empty">Nothing stands out in this window.</div>
            ) : (
              insights.map((insight) => (
                <button
                  key={insight.head}
                  type="button"
                  className={`ins ${insight.tone}`}
                  data-code={insight.junctionId}
                  onClick={() => insight.junctionId && focusJunction(insight.junctionId)}
                >
                  <b>{insight.head}</b>
                  <span>{insight.body}</span>
                  {insight.junctionId && <em>Focus junction →</em>}
                </button>
              ))
            )}
          </div>
        </section>
      </div>

      <section className="panel" aria-label="Congestion heatmap">
        <div className="panel-h">
          <span className="t">Where &amp; when congestion happens</span>
          <span className="r">avg queue per junction per hour · click a row to focus</span>
        </div>
        <div className="panel-b">
          <PanelBody panel={heat} empty={!heat.data || heat.data.cells.length === 0}>
            {heat.data && (
              <AnalyticsHeatmap
                heatmap={heat.data}
                selectedJunctionId={junctionId}
                onFocus={focusJunction}
              />
            )}
          </PanelBody>
        </div>
      </section>

      <div className="gridrow r-3">
        <section className="panel" aria-label="Wait by control mode">
          <div className="panel-h">
            <span className="t">Wait by control mode</span>
            <span className="r">p10 · p25 · median · p75 · p90</span>
          </div>
          <div className="panel-b">
            <PanelBody panel={dist} empty={!dist.data || dist.data.modeWait.length === 0}>
              {dist.data && <ModeWaitChart modes={dist.data.modeWait} />}
            </PanelBody>
          </div>
        </section>
        <section className="panel" aria-label="Queue distribution">
          <div className="panel-h">
            <span className="t">Queue distribution</span>
            <span className="r">peak queue per sample</span>
          </div>
          <div className="panel-b">
            <PanelBody panel={dist} empty={!dist.data || dist.data.queueHistogram.length === 0}>
              {dist.data && <QueueHistogramChart bins={dist.data.queueHistogram} />}
            </PanelBody>
          </div>
        </section>
        <section className="panel" aria-label="Queue versus wait">
          <div className="panel-h">
            <span className="t">Queue vs wait</span>
            <span className="r">one bubble per junction</span>
          </div>
          <div className="panel-b">
            <PanelBody
              panel={junctionStats}
              empty={!junctionStats.data || junctionStats.data.length === 0}
            >
              {junctionStats.data && (
                <QueueVsWaitChart junctions={junctionStats.data} selectedJunctionId={junctionId} />
              )}
            </PanelBody>
          </div>
        </section>
      </div>

      <div className="gridrow r-1-1">
        <section className="panel" aria-label="Junction ranking">
          <div className="panel-h">
            <span className="t">Junction ranking</span>
            <span className="r">
              <Segmented
                label="Rank by"
                small
                options={RANKS}
                value={rankBy}
                onChange={(key) => setParam('rank', key)}
              />
            </span>
          </div>
          <div className="panel-b">
            <PanelBody
              panel={junctionStats}
              empty={!junctionStats.data || junctionStats.data.length === 0}
            >
              {junctionStats.data && (
                <JunctionRankingChart
                  junctions={junctionStats.data}
                  rankBy={rankBy}
                  selectedJunctionId={junctionId}
                  onFocus={focusJunction}
                />
              )}
            </PanelBody>
          </div>
        </section>
        <section className="panel" aria-label="Alerts over time">
          <div className="panel-h">
            <span className="t">Alerts opened</span>
            <span className="r">by rule, per hour</span>
          </div>
          <div className="panel-b">
            <PanelBody panel={alerts} empty={!alerts.data || alerts.data.total === 0}>
              {alerts.data && <AlertsByHourChart alerts={alerts.data} />}
            </PanelBody>
          </div>
        </section>
      </div>

      <p className="datanote">
        Average wait is the mean of the wait each vehicle actually served in the window, weighted by
        how many vehicles that was. Throughput counts vehicles served between snapshots; for rows
        written before the windowed columns existed it is derived from the steps of the cumulative
        counter, ignoring a restart and any step too large to be one snapshot of traffic.
        {kpis.data && kpis.data.legacySamples > 0 && (
          <>
            {' '}
            {kpis.data.windowed ? (
              <>
                {num(kpis.data.legacySamples)} samples in this window predate those columns and are
                left out of the average wait.
              </>
            ) : (
              <>
                Every sample in this window predates those columns, so the average wait falls back
                to the stored running average since the simulator started.
              </>
            )}
          </>
        )}
      </p>
    </div>
  );
}
