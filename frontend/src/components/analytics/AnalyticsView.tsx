'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ChartConfiguration } from 'chart.js';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import { ChartCanvas } from '@/components/charts/ChartCanvas';
import { annotationsPlugin, type AnnotationLine } from '@/components/charts/annotations';
import { MODE_COLORS, alpha, type ChartColors } from '@/components/charts/theme';
import { Sparkline } from '@/components/dashboard/Sparkline';
import { NETWORK_TIME_ZONE, pct } from '@/lib/format';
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

const RANGES: Array<{ key: AnalyticsWindow; labelKey: string }> = [
  { key: '1h', labelKey: 'range.1h' },
  { key: '6h', labelKey: 'range.6h' },
  { key: '24h', labelKey: 'range.24h' },
  { key: '7d', labelKey: 'range.7d' },
];

const ALL_MODES: ControlMode[] = ['actuated', 'ai', 'fixed', 'manual'];

const MODE_KEY: Record<ControlMode, string> = {
  actuated: 'modeNames.actuated',
  ai: 'modeNames.ai',
  fixed: 'modeNames.fixed',
  manual: 'modeNames.manual',
};

const METRICS: Array<{ key: TrendMetric; labelKey: string; unitKey: string; color: string }> = [
  { key: 'avgWait', labelKey: 'metric.avgWait', unitKey: 'units.s', color: '#f2c14b' },
  { key: 'avgQueue', labelKey: 'metric.avgQueue', unitKey: 'units.veh', color: '#3fcfb6' },
  {
    key: 'throughput',
    labelKey: 'metric.throughput',
    unitKey: 'units.vehPerHour',
    color: '#8fa2ff',
  },
  { key: 'peakQueue', labelKey: 'metric.peakQueue', unitKey: 'units.veh', color: '#e2588f' },
];

const CHART_TYPES: Array<{ key: 'line' | 'area' | 'bar'; labelKey: string }> = [
  { key: 'line', labelKey: 'chartType.line' },
  { key: 'area', labelKey: 'chartType.area' },
  { key: 'bar', labelKey: 'chartType.bar' },
];

const RANKS: Array<{ key: RankKey; labelKey: string }> = [
  { key: 'avgWait', labelKey: 'rank.avgWait' },
  { key: 'p95Queue', labelKey: 'rank.p95Queue' },
  { key: 'avgQueue', labelKey: 'rank.avgQueue' },
];

/** Every instant is drawn in the network's local time, so a chart and the
 * console clock agree whichever locale the console is in. */
const CLOCK = {
  timeZone: NETWORK_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
} as const;

const STAMP_SHORT = {
  timeZone: NETWORK_TIME_ZONE,
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
} as const;

const ONE_DP = { minimumFractionDigits: 1, maximumFractionDigits: 1 } as const;
/** A share or a change, drawn the way the locale writes a percentage. */
const PERCENT_NO_DP = { style: 'percent', maximumFractionDigits: 0 } as const;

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
  const t = useTranslations('analytics');
  if (panel.error) {
    return (
      <div className="empty">
        <p>{panel.error}</p>
        <button type="button" className="btn ghost" onClick={panel.reload}>
          {t('retry')}
        </button>
      </div>
    );
  }
  if (panel.loading && !panel.data) return <div className="skeleton" />;
  if (empty) return <div className="empty">{t('emptyWindow')}</div>;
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
  const t = useTranslations('analytics');
  const format = useFormatter();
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
            {delta < 0 ? '▼' : '▲'} {format.number(Math.abs(delta) / 100, PERCENT_NO_DP)}
          </span>
        )}
        <span className="faint">{showDelta ? t('kpi.halfComparison') : (note ?? '')}</span>
      </div>
      {spark && spark.length > 1 && (
        <Sparkline className="spark" data={spark} color={sparkColor ?? '#8fa2ff'} />
      )}
    </div>
  );
}

export function AnalyticsView() {
  const t = useTranslations('analytics');
  const format = useFormatter();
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

  const kpis = usePanel<ApiAnalyticsKpis>(loadKpis, ready, t);
  const trend = usePanel<ApiAnalyticsTrendResponse>(loadTrend, ready, t);
  const heat = usePanel<ApiAnalyticsHeatmap>(loadHeat, ready, t);
  const dist = usePanel<ApiAnalyticsDistributions>(loadDist, ready, t);
  const junctionStats = usePanel<ApiJunctionStat[]>(loadJunctions, ready, t);
  const alerts = usePanel<ApiAlertsByHour>(loadAlerts, ready, t);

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
  const metricLabel = t(metricMeta.labelKey);
  const metricUnit = t(metricMeta.unitKey);
  const modeName = useCallback(
    (mode: string) => (MODE_KEY[mode as ControlMode] ? t(MODE_KEY[mode as ControlMode]) : mode),
    [t]
  );

  const trendBuild = useCallback(
    (c: ChartColors): ChartConfiguration => ({
      type: chartType === 'bar' ? 'bar' : 'line',
      data: {
        labels: points.map((p) => format.dateTime(new Date(p.t), CLOCK)),
        datasets: [
          {
            label: t('charts.datasetLabel', { metric: metricLabel, unit: metricUnit }),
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
              // One formatter call rather than a message: the day and the hour
              // of a bucket are a single instant in the network's own time.
              title: (items) =>
                format.dateTime(new Date(points[items[0].dataIndex].t), STAMP_SHORT),
              label: (item) =>
                t('charts.tooltipValue', {
                  metric: metricLabel,
                  value: item.formattedValue,
                  unit: metricUnit,
                }),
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
            title: { display: true, text: metricUnit },
          },
        },
      },
      plugins: [annotationsPlugin],
    }),
    [points, metric, metricMeta, metricLabel, metricUnit, chartType, annotations, format, t]
  );

  const insights = useMemo(
    () =>
      buildInsights(
        {
          points,
          bucketMinutes,
          junctions: junctionStats.data ?? [],
          alerts: alerts.data ?? { hours: [], rules: [], total: 0 },
          modeWait: dist.data?.modeWait ?? [],
          releases: trendData?.annotations.releases ?? [],
          restarts: trendData?.annotations.restarts ?? [],
          selectedJunctionId: junctionId || null,
        },
        t,
        format.number
      ),
    [
      points,
      bucketMinutes,
      junctionStats.data,
      alerts.data,
      dist.data,
      trendData,
      junctionId,
      t,
      format.number,
    ]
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
          <div className="crumb">{t('crumb')}</div>
          <h1>{t('heading')}</h1>
        </div>
      </div>

      <section className="filterbar" aria-label={t('filters.label')}>
        <Segmented
          label={t('filters.timeRange')}
          options={RANGES.map((r) => ({ key: r.key, label: t(r.labelKey) }))}
          value={range}
          onChange={(key) => setParam('range', key)}
        />
        <label className="fld">
          <span className="lbl">{t('junction')}</span>
          <select value={junctionId} onChange={(e) => setParam('junction', e.target.value)}>
            <option value="">{t('filters.allJunctions', { count: junctions.length || 28 })}</option>
            {junctions.map((j) => (
              <option key={j.id} value={j.id}>
                {j.code} · {j.name}
              </option>
            ))}
          </select>
        </label>
        <div className="chips" role="group" aria-label={t('filters.controlMode')}>
          {ALL_MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              className="chip-tog"
              aria-pressed={selectedModes.includes(mode)}
              onClick={() => toggleMode(mode)}
            >
              <i style={{ background: MODE_COLORS[mode] }} />
              {modeName(mode)}
            </button>
          ))}
        </div>
        <label className="tog">
          <input
            type="checkbox"
            checked={eventsOnCharts}
            onChange={(e) => setParam('events', e.target.checked ? null : '0')}
          />
          {t('filters.eventsOnCharts')}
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
          {copied ? t('actions.linkCopied') : t('actions.copyLink')}
        </button>
        <button
          type="button"
          className="btn"
          disabled={points.length === 0}
          onClick={() => downloadCsv(`greenwave-trend-${range}.csv`, trendCsv(points))}
        >
          {t('export')}
        </button>
      </section>

      <section className="kpis" aria-label={t('sections.keyFigures')}>
        <PanelBody panel={kpis} empty={!kpis.data || kpis.data.samples === 0}>
          {kpis.data && (
            <>
              <KpiCard
                label={t('metric.avgWait')}
                value={
                  kpis.data.avgWait < 100
                    ? format.number(kpis.data.avgWait, ONE_DP)
                    : format.number(Math.round(kpis.data.avgWait))
                }
                unit={t('units.s')}
                delta={halves?.avgWait}
                goodDirection="down"
                spark={points.map((p) => p.avgWait)}
                sparkColor={METRICS[0].color}
              />
              <KpiCard
                label={t('metric.avgQueue')}
                value={format.number(kpis.data.avgQueue, ONE_DP)}
                unit={t('units.veh')}
                delta={halves?.avgQueue}
                goodDirection="down"
                spark={points.map((p) => p.avgQueue)}
                sparkColor={METRICS[1].color}
              />
              <KpiCard
                label={t('kpi.p95Queue')}
                value={format.number(kpis.data.p95Queue, ONE_DP)}
                unit={t('units.veh')}
                note={selectedJunction ? selectedJunction.code : t('network')}
                spark={points.map((p) => p.peakQueue)}
                sparkColor={METRICS[3].color}
              />
              <KpiCard
                label={t('metric.throughput')}
                value={format.number(Math.round(kpis.data.throughput))}
                unit={t('units.vehPerHour')}
                delta={halves?.throughput}
                goodDirection="up"
                spark={points.map((p) => p.throughput)}
                sparkColor={METRICS[2].color}
              />
              <KpiCard
                label={t('kpi.alertsOpened')}
                value={format.number(alerts.data?.total ?? 0)}
                unit=""
                note={selectedJunction ? selectedJunction.code : t('network')}
                spark={alertsPerBucket}
                sparkColor="#8fa2ff"
              />
              <div className="kpi">
                <div className="lbl">{t('kpi.controlModes')}</div>
                <div className="v">
                  {format.number(modeShares?.rows.length ?? 0)}
                  <small> {t('kpi.inUse')}</small>
                </div>
                <div className="stack">
                  {modeShares?.rows.map((row) => (
                    <i
                      key={row.mode}
                      title={t('kpi.modeShare', {
                        mode: modeName(row.mode),
                        share: format.number((row.samples / modeShares.total) * 100, ONE_DP),
                      })}
                      style={{
                        width: `${Math.max(1.5, (row.samples / modeShares.total) * 100)}%`,
                        background: MODE_COLORS[row.mode] ?? '#8a93c9',
                      }}
                    />
                  ))}
                </div>
                <div className="s faint">
                  {modeShares?.rows
                    .map((row) =>
                      t('kpi.modeShare', {
                        mode: modeName(row.mode),
                        share: format.number((row.samples / modeShares.total) * 100, {
                          maximumFractionDigits: row.samples / modeShares.total < 0.01 ? 2 : 0,
                        }),
                      })
                    )
                    .join(' · ')}
                </div>
              </div>
            </>
          )}
        </PanelBody>
      </section>

      <div className="gridrow r-2-1">
        <section className="panel" aria-label={t('sections.trend')}>
          <div className="panel-h">
            <span className="t">{t('trend.title')}</span>
            <Segmented
              label={t('filters.metric')}
              small
              options={METRICS.map((m) => ({ key: m.key, label: t(m.labelKey) }))}
              value={metric}
              onChange={(key) => setParam('metric', key)}
            />
            <span className="r">
              <Segmented
                label={t('filters.chartType')}
                small
                options={CHART_TYPES.map((c) => ({ key: c.key, label: t(c.labelKey) }))}
                value={chartType}
                onChange={(key) => setParam('type', key)}
              />
            </span>
          </div>
          <div className="panel-b">
            <PanelBody panel={trend} empty={points.length === 0}>
              <div className="chartbox h300">
                <ChartCanvas
                  build={trendBuild}
                  ariaLabel={t('trend.aria', { metric: metricLabel })}
                />
              </div>
              <div className="note-line">
                {t('trend.note', {
                  scope: selectedJunction ? selectedJunction.code : t('trend.scopeNetwork'),
                  count: points.length,
                  minutes: bucketMinutes,
                })}
                {eventsOnCharts && (
                  <>
                    {' · '}
                    <span style={{ color: '#8a93c9' }}>▮</span> {t('trend.legendRestart')} ·{' '}
                    <span style={{ color: '#3fcfb6' }}>▮</span> {t('trend.legendController')}
                  </>
                )}
              </div>
            </PanelBody>
          </div>
        </section>

        <section className="panel" aria-label={t('sections.insights')}>
          <div className="panel-h">
            <span className="t">{t('insights.title')}</span>
            <span className="r">{t('insights.autoGenerated')}</span>
          </div>
          <div className="panel-b insights">
            {insights.length === 0 ? (
              <div className="empty">{t('insights.empty')}</div>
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
                  {insight.junctionId && <em>{t('insights.focus')}</em>}
                </button>
              ))
            )}
          </div>
        </section>
      </div>

      <section className="panel" aria-label={t('sections.heatmap')}>
        <div className="panel-h">
          <span className="t">{t('heatmap.title')}</span>
          <span className="r">{t('heatmap.subtitle')}</span>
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
        <section className="panel" aria-label={t('sections.modeWait')}>
          <div className="panel-h">
            <span className="t">{t('modeWait.title')}</span>
            <span className="r">{t('modeWait.subtitle')}</span>
          </div>
          <div className="panel-b">
            <PanelBody panel={dist} empty={!dist.data || dist.data.modeWait.length === 0}>
              {dist.data && <ModeWaitChart modes={dist.data.modeWait} />}
            </PanelBody>
          </div>
        </section>
        <section className="panel" aria-label={t('sections.queueDistribution')}>
          <div className="panel-h">
            <span className="t">{t('queueDistribution.title')}</span>
            <span className="r">{t('queueDistribution.subtitle')}</span>
          </div>
          <div className="panel-b">
            <PanelBody panel={dist} empty={!dist.data || dist.data.queueHistogram.length === 0}>
              {dist.data && <QueueHistogramChart bins={dist.data.queueHistogram} />}
            </PanelBody>
          </div>
        </section>
        <section className="panel" aria-label={t('sections.queueVsWait')}>
          <div className="panel-h">
            <span className="t">{t('queueVsWait.title')}</span>
            <span className="r">{t('queueVsWait.subtitle')}</span>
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
        <section className="panel" aria-label={t('sections.ranking')}>
          <div className="panel-h">
            <span className="t">{t('ranking.title')}</span>
            <span className="r">
              <Segmented
                label={t('filters.rankBy')}
                small
                options={RANKS.map((r) => ({ key: r.key, label: t(r.labelKey) }))}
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
        <section className="panel" aria-label={t('sections.alertsOverTime')}>
          <div className="panel-h">
            <span className="t">{t('alertsPanel.title')}</span>
            <span className="r">{t('alertsPanel.subtitle')}</span>
          </div>
          <div className="panel-b">
            <PanelBody panel={alerts} empty={!alerts.data || alerts.data.total === 0}>
              {alerts.data && <AlertsByHourChart alerts={alerts.data} />}
            </PanelBody>
          </div>
        </section>
      </div>

      <p className="datanote">
        {t('note.body')}
        {kpis.data && kpis.data.legacySamples > 0 && (
          <>
            {' '}
            {kpis.data.windowed
              ? t('note.legacyWindowed', { count: kpis.data.legacySamples })
              : t('note.legacyAll')}
          </>
        )}
      </p>
    </div>
  );
}
