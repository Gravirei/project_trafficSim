'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ChartConfiguration } from 'chart.js';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import { ChartCanvas } from '@/components/charts/ChartCanvas';
import { MODE_COLORS, alpha, type ChartColors } from '@/components/charts/theme';
import { NETWORK_TIME_ZONE, pct } from '@/lib/format';
import type {
  ApiExperiment,
  ApiExperimentMode,
  ApiExperimentSummary,
  ApiJunction,
} from '@/lib/api/types';
import {
  METRICS,
  MODE_KEY,
  baselineRun,
  candidateRuns,
  compareRuns,
  hasSeries,
  offlineAiRuns,
  score,
  seriesLabel,
  verdict,
  winnerBadge,
  type TranslateFn,
} from './experimentCompare';
import { downloadCsv, csvRow } from './csv';
import { expectedLoad } from './load';

const DURATIONS = [
  { key: 300, labelKey: 'duration.5' },
  { key: 900, labelKey: 'duration.15' },
  { key: 1800, labelKey: 'duration.30' },
  { key: 3600, labelKey: 'duration.60' },
] as const;

/** The only modes an offline run can actually execute. */
const FORM_MODES: ApiExperimentMode[] = ['fixed', 'actuated', 'ai', 'manual'];

const DEFAULT_DEMAND = 20;

const STAMP_SHORT = {
  timeZone: NETWORK_TIME_ZONE,
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
} as const;
const ONE_DP = { minimumFractionDigits: 1, maximumFractionDigits: 1 } as const;
const NO_DP = { maximumFractionDigits: 0 } as const;
const SIGNED_ONE_DP = {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
  signDisplay: 'exceptZero',
} as const;
/** A change, drawn the way the locale writes a percentage. */
const SIGNED_PERCENT = {
  style: 'percent',
  maximumFractionDigits: 0,
  signDisplay: 'exceptZero',
} as const;

function runExportCsv(experiment: ApiExperiment, t: TranslateFn): string {
  const header = csvRow([
    t('csv.mode'),
    t('csv.served'),
    t('csv.avgWait'),
    t('csv.p95Queue'),
    t('csv.peakQueue'),
    t('csv.longestWait'),
    t('csv.throughput'),
  ]);
  const rows = experiment.runs.map((run) =>
    csvRow([
      run.mode,
      run.served,
      run.avgWait.toFixed(3),
      run.p95Queue,
      run.peakQueue,
      run.maxWait.toFixed(3),
      run.throughput.toFixed(3),
    ])
  );
  return [header, ...rows].join('\n') + '\n';
}

function downloadJson(filename: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function MiniDemand({ demand, legs }: { demand: number[]; legs: string[] }) {
  const t = useTranslations('experiments');
  const format = useFormatter();
  const max = Math.max(1, ...demand);
  return (
    <div>
      <div className="lbl" style={{ marginBottom: 4 }}>
        {t('form.demand')}
      </div>
      <div className="demand-mini">
        {demand.map((value, i) => (
          <div
            key={i}
            style={{ height: `${(value / max) * 100}%` }}
            title={t('form.approachTitle', {
              leg: legs[i] ?? t('form.approachFallback', { index: i + 1 }),
              value: format.number(value),
            })}
          >
            {legs[i] ?? i + 1}
          </div>
        ))}
      </div>
    </div>
  );
}

export function ExperimentView() {
  const t = useTranslations('experiments');
  const tAnalytics = useTranslations('analytics');
  const format = useFormatter();
  const { api, status, session } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const ready = status === 'ready';
  const isAdmin = session?.user.role === 'ADMIN';

  const [junctions, setJunctions] = useState<ApiJunction[]>([]);
  const [experiments, setExperiments] = useState<ApiExperimentSummary[]>([]);
  const [selected, setSelected] = useState<ApiExperiment | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

  // form
  const [name, setName] = useState('');
  const [junctionId, setJunctionId] = useState('');
  const [durationS, setDurationS] = useState(900);
  const [seed, setSeed] = useState(7101);
  const [demand, setDemand] = useState<number[]>([
    DEFAULT_DEMAND,
    DEFAULT_DEMAND,
    DEFAULT_DEMAND,
    DEFAULT_DEMAND,
  ]);
  const [modes, setModes] = useState<ApiExperimentMode[]>(['fixed', 'actuated']);
  const [running, setRunning] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // which mode is compared against the baseline when there are more than two
  const [comparedMode, setComparedMode] = useState<ApiExperimentMode | null>(null);

  const selectedId = params.get('exp');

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

  useEffect(() => {
    if (!ready) return;
    api
      .getJunctions()
      .then((rows) => setJunctions([...rows].sort((a, b) => a.code.localeCompare(b.code))))
      .catch(() => setJunctions([]));
  }, [api, ready]);

  const loadList = useCallback(async () => {
    if (!ready) return;
    setLoadingList(true);
    try {
      setExperiments(await api.listExperiments());
      setListError(null);
    } catch (err) {
      setListError(err instanceof Error ? err.message : t('requestFailed'));
    } finally {
      setLoadingList(false);
    }
  }, [api, ready, t]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  // An empty detail panel is a worse first view than the newest experiment.
  useEffect(() => {
    if (ready && !selectedId && experiments.length > 0) {
      setParam('exp', String(experiments[0].id));
    }
  }, [ready, selectedId, experiments, setParam]);

  useEffect(() => {
    if (!ready || !selectedId) {
      setSelected(null);
      return;
    }
    let cancelled = false;
    api
      .getExperiment(selectedId)
      .then((experiment) => {
        if (!cancelled) {
          setSelected(experiment);
          setDetailError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setDetailError(err instanceof Error ? err.message : t('requestFailed'));
      });
    return () => {
      cancelled = true;
    };
  }, [api, ready, selectedId, t]);

  // The form starts on a real junction so the approach sliders have labels.
  useEffect(() => {
    if (!junctionId && junctions.length > 0) setJunctionId(junctions[0].id);
  }, [junctionId, junctions]);

  const formJunction = junctions.find((j) => j.id === junctionId) ?? null;
  const legs = formJunction?.leg_names ?? [];

  // The slider count follows the junction, keeping whatever was already set.
  useEffect(() => {
    if (!formJunction) return;
    setDemand((prev) =>
      Array.from({ length: formJunction.legs }, (_, i) => prev[i] ?? DEFAULT_DEMAND)
    );
  }, [formJunction]);

  const load = useMemo(
    () => expectedLoad(demand, tAnalytics, format.number),
    [demand, tAnalytics, format.number]
  );

  async function run() {
    setRunning(true);
    setFormError(null);
    try {
      const created = await api.createExperiment({
        junctionId,
        name,
        modes,
        durationS,
        demand,
        seed,
      });
      await loadList();
      setParam('exp', String(created.id));
      setName('');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t('requestFailed'));
    } finally {
      setRunning(false);
    }
  }

  async function rerun() {
    if (!selected) return;
    setRunning(true);
    try {
      setSelected(await api.rerunExperiment(String(selected.id)));
      await loadList();
      setDetailError(null);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : t('requestFailed'));
    } finally {
      setRunning(false);
    }
  }

  function duplicate() {
    if (!selected) return;
    setName(t('list.copySuffix', { name: selected.name }));
    setJunctionId(selected.junction_id);
    setDurationS(selected.duration_s);
    setSeed(Number(selected.seed));
    setDemand(selected.demand_profile);
    setModes(selected.modes.filter((m) => m !== 'ai'));
  }

  // ---- summary across experiments ----
  const summaryRows = useMemo(
    () =>
      [...experiments]
        .reverse()
        .map((experiment) => {
          const fixed = experiment.runs.find((r) => r.mode === 'fixed');
          const adaptive = experiment.runs.find((r) => r.mode === 'actuated');
          if (!fixed || !adaptive) return null;
          return {
            experiment,
            label: `${experiment.code} · ${experiment.name}`,
            wait: pct(adaptive.avgWait, fixed.avgWait),
            p95: pct(adaptive.p95Queue, fixed.p95Queue),
            throughput: pct(adaptive.throughput, fixed.throughput),
          };
        })
        .filter((row): row is NonNullable<typeof row> => row !== null),
    [experiments]
  );

  const summaryBuild = useCallback(
    (c: ChartColors): ChartConfiguration => ({
      type: 'bar',
      data: {
        labels: summaryRows.map((row) => row.label),
        datasets: [
          {
            label: t('summary.avgWait'),
            data: summaryRows.map((r) => r.wait),
            backgroundColor: c.amber,
          },
          {
            label: t('summary.p95Queue'),
            data: summaryRows.map((r) => r.p95),
            backgroundColor: c.pink,
          },
          {
            label: t('summary.throughput'),
            data: summaryRows.map((r) => r.throughput),
            backgroundColor: c.mint,
          },
        ],
      },
      options: {
        plugins: {
          legend: { position: 'top', align: 'end' },
          tooltip: {
            callbacks: {
              label: (item) =>
                t('summary.tooltip', {
                  label: item.dataset.label ?? '',
                  value: format.number(item.parsed.y ?? 0, SIGNED_ONE_DP),
                }),
            },
          },
        },
        onClick: (_event, elements) => {
          const hit = elements[0];
          if (hit) setParam('exp', String(summaryRows[hit.index].experiment.id));
        },
        scales: {
          x: { grid: { display: false }, ticks: { font: { size: 10 } } },
          y: {
            grid: { color: c.rule2 },
            ticks: {
              callback: (v) =>
                format.number(Number(v) / 100, {
                  style: 'percent',
                  maximumFractionDigits: 0,
                }),
            },
            title: { display: true, text: t('summary.axis') },
          },
        },
      },
    }),
    [summaryRows, setParam, format, t]
  );

  // ---- detail ----
  const baseline = useMemo(() => (selected ? baselineRun(selected.runs) : undefined), [selected]);
  const candidates = useMemo(() => (selected ? candidateRuns(selected.runs) : []), [selected]);
  const compared = useMemo(
    () =>
      candidates.find((run) => run.mode === comparedMode) ??
      candidates.find((run) => run.mode === 'actuated') ??
      candidates[0],
    [candidates, comparedMode]
  );

  const comparisons = useMemo(
    () => (baseline && compared ? compareRuns(baseline, compared) : []),
    [baseline, compared]
  );
  const summary = useMemo(
    () => (selected && baseline && compared ? verdict(selected, baseline, compared, t) : null),
    [selected, baseline, compared, t]
  );
  const seriesRuns = useMemo(
    () => (selected && baseline && compared ? [baseline, compared] : []),
    [selected, baseline, compared]
  );
  const withSeries = selected ? hasSeries(selected.runs) : false;
  const aiRuns = selected ? offlineAiRuns(selected.runs) : [];

  const queueBuild = useCallback(
    (c: ChartColors): ChartConfiguration => ({
      type: 'line',
      data: {
        labels: (seriesRuns[0]?.series ?? []).map((p) => seriesLabel(p.t, t)),
        datasets: seriesRuns.map((run) => ({
          label: t(MODE_KEY[run.mode]),
          data: (run.series ?? []).map((p) => p.queue),
          borderColor: MODE_COLORS[run.mode] ?? c.off,
          backgroundColor: alpha(MODE_COLORS[run.mode] ?? c.off, 0.12),
          fill: true,
          pointRadius: 0,
          borderWidth: 2,
          tension: 0.25,
        })),
      },
      options: {
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { position: 'top', align: 'end' } },
        scales: {
          x: {
            grid: { display: false },
            ticks: { maxTicksLimit: 8, maxRotation: 0 },
            title: { display: true, text: t('queueChart.timeAxis') },
          },
          y: { beginAtZero: true, grid: { color: c.rule2 } },
        },
      },
    }),
    [seriesRuns, t]
  );

  const radarBuild = useCallback(
    (c: ChartColors): ChartConfiguration => ({
      type: 'radar',
      data: {
        labels: METRICS.map((m) => t(m.labelKey)),
        datasets: seriesRuns.map((run) => ({
          label: t(MODE_KEY[run.mode]),
          data: METRICS.map((m) => score(m, baseline![m.key], run[m.key])),
          borderColor: MODE_COLORS[run.mode] ?? c.off,
          backgroundColor: alpha(MODE_COLORS[run.mode] ?? c.off, 0.2),
          pointRadius: 3,
          borderWidth: 2,
        })),
      },
      options: {
        plugins: { legend: { position: 'top', align: 'end' } },
        scales: {
          r: {
            min: 0,
            max: 100,
            ticks: { display: false, stepSize: 25 },
            grid: { color: c.rule2 },
            angleLines: { color: c.rule2 },
            pointLabels: { color: c.ink2, font: { size: 11 } },
          },
        },
      },
    }),
    [seriesRuns, baseline, t]
  );

  const servedBuild = useCallback(
    (c: ChartColors): ChartConfiguration => ({
      type: 'line',
      data: {
        labels: (seriesRuns[0]?.series ?? []).map((p) => seriesLabel(p.t, t)),
        datasets: seriesRuns.map((run) => ({
          label: t(MODE_KEY[run.mode]),
          data: (run.series ?? []).map((p) => p.served),
          borderColor: MODE_COLORS[run.mode] ?? c.off,
          pointRadius: 0,
          borderWidth: 2,
        })),
      },
      options: {
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { position: 'top', align: 'end' } },
        scales: {
          x: { grid: { display: false }, ticks: { maxTicksLimit: 10, maxRotation: 0 } },
          y: { beginAtZero: true, grid: { color: c.rule2 } },
        },
      },
    }),
    [seriesRuns, t]
  );

  return (
    <div className="content">
      <div className="pagehead">
        <div>
          <div className="crumb">{t('crumb')}</div>
          <h1>{t('heading')}</h1>
        </div>
      </div>

      <section className="panel" aria-label={t('summary.title')}>
        <div className="panel-h">
          <span className="t">{t('summary.title')}</span>
          <span className="r">{t('summary.subtitle')}</span>
        </div>
        <div className="panel-b">
          {listError ? (
            <div className="empty">
              <p>{listError}</p>
              <button type="button" className="btn ghost" onClick={() => void loadList()}>
                {t('retry')}
              </button>
            </div>
          ) : loadingList && experiments.length === 0 ? (
            <div className="skeleton" />
          ) : summaryRows.length === 0 ? (
            <div className="empty">{t('summary.empty')}</div>
          ) : (
            <div className="chartbox h200">
              <ChartCanvas build={summaryBuild} ariaLabel={t('summary.aria')} />
            </div>
          )}
        </div>
      </section>

      <div className="gridrow r-1-2">
        <div className="stackcol">
          <section className="panel builder" aria-label={t('form.title')}>
            <div className="panel-h">
              <span className="t">{t('form.title')}</span>
            </div>
            <div className="panel-b">
              <label className="fld">
                <span className="lbl">{t('form.name')}</span>
                <input value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <div className="gridrow r-1-1" style={{ gap: 10 }}>
                <label className="fld">
                  <span className="lbl">{t('form.junction')}</span>
                  <select value={junctionId} onChange={(e) => setJunctionId(e.target.value)}>
                    <option value="">—</option>
                    {junctions.map((j) => (
                      <option key={j.id} value={j.id}>
                        {j.code} · {j.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="fld">
                  <span className="lbl">{t('form.duration')}</span>
                  <select value={durationS} onChange={(e) => setDurationS(Number(e.target.value))}>
                    {DURATIONS.map((d) => (
                      <option key={d.key} value={d.key}>
                        {t(d.labelKey)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="fld">
                <span className="lbl">
                  {t('form.seed')}{' '}
                  <span
                    className="faint"
                    style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 400 }}
                  >
                    {t('form.seedHint')}
                  </span>
                </span>
                <span style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="mono"
                    value={seed}
                    onChange={(e) => setSeed(Number(e.target.value) || 1)}
                  />
                  <button
                    type="button"
                    className="btn ghost"
                    title={t('form.randomSeed')}
                    aria-label={t('form.randomSeed')}
                    onClick={() => setSeed(Math.floor(Math.random() * 9000) + 1000)}
                  >
                    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                      <rect
                        x="0.75"
                        y="0.75"
                        width="12.5"
                        height="12.5"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                      />
                      <rect x="2.5" y="2.5" width="2" height="2" fill="currentColor" />
                      <rect x="9.5" y="2.5" width="2" height="2" fill="currentColor" />
                      <rect x="6" y="6" width="2" height="2" fill="currentColor" />
                      <rect x="2.5" y="9.5" width="2" height="2" fill="currentColor" />
                      <rect x="9.5" y="9.5" width="2" height="2" fill="currentColor" />
                    </svg>
                  </button>
                </span>
              </label>
              <div>
                <div className="lbl" style={{ marginBottom: 6 }}>
                  {t('form.demandPerApproach')}
                </div>
                <div style={{ display: 'grid', gap: 6 }}>
                  {legs.map((leg, i) => (
                    <label key={leg} className="dem">
                      <span>{leg}</span>
                      <input
                        type="range"
                        min={0}
                        max={60}
                        value={demand[i] ?? DEFAULT_DEMAND}
                        aria-label={t('form.approachDemandAria', { leg })}
                        onChange={(e) => {
                          const next = [...demand];
                          next[i] = Number(e.target.value);
                          setDemand(next);
                        }}
                      />
                      <span>{format.number(demand[i] ?? DEFAULT_DEMAND)}</span>
                    </label>
                  ))}
                  {legs.length === 0 && (
                    <span className="faint" style={{ fontSize: 11 }}>
                      {t('form.chooseJunction')}
                    </span>
                  )}
                </div>
              </div>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span className="lbl">{t('form.expectedLoad')}</span>
                  <span className="mono">
                    {t('form.loadOfCapacity', {
                      value: format.number(Math.round(load.load * 100)),
                    })}
                  </span>
                </div>
                <div className="gauge" title={t('form.gaugeTitle')}>
                  <i
                    style={{
                      width: `${Math.min(100, Math.round(load.load * 100))}%`,
                      background:
                        load.band === 'over'
                          ? 'var(--jam)'
                          : load.band === 'near'
                            ? 'var(--busy)'
                            : 'var(--free)',
                    }}
                  />
                  <b />
                </div>
                <div className="faint" style={{ fontSize: 11, marginTop: 4 }}>
                  {load.note}
                </div>
              </div>
              <div>
                <div className="lbl" style={{ marginBottom: 6 }}>
                  {t('form.modes')}
                </div>
                <div className="modepick">
                  {FORM_MODES.map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      className="chip-tog"
                      aria-pressed={modes.includes(mode)}
                      disabled={mode === 'ai'}
                      title={mode === 'ai' ? t('form.aiModeTitle') : undefined}
                      onClick={() =>
                        setModes((prev) => {
                          if (prev.includes(mode)) {
                            return prev.length > 2 ? prev.filter((m) => m !== mode) : prev;
                          }
                          return [...prev, mode];
                        })
                      }
                    >
                      <i style={{ background: MODE_COLORS[mode] }} />
                      {t(MODE_KEY[mode])}
                    </button>
                  ))}
                </div>
              </div>
              <button
                type="button"
                className="btn solid"
                style={{ justifyContent: 'center' }}
                disabled={running || !junctionId || name.trim().length < 3 || modes.length < 2}
                onClick={() => void run()}
              >
                {running ? t('form.running') : t('form.run')}
              </button>
              {running && (
                <div>
                  <div className="faint" style={{ fontSize: 12 }}>
                    {t('form.runningDetail', {
                      modes: modes.map((mode) => t(MODE_KEY[mode])).join(' vs '),
                      junction: formJunction?.code ?? '—',
                    })}
                  </div>
                  <div className="runbar">
                    <i />
                  </div>
                </div>
              )}
              {formError && (
                <p role="alert" className="faint" style={{ fontSize: 12 }}>
                  {formError}
                </p>
              )}
            </div>
          </section>

          <section className="panel" aria-label={t('list.title')}>
            <div className="panel-h">
              <span className="t">{t('list.title')}</span>
              <span className="r">{t('list.count', { count: experiments.length })}</span>
            </div>
            <div className="panel-b rows exlist">
              {experiments.length === 0 && !loadingList && (
                <div className="empty">{t('list.empty')}</div>
              )}
              {experiments.map((experiment) => {
                const badge = winnerBadge(experiment);
                return (
                  <button
                    key={experiment.id}
                    type="button"
                    className={`r-item${String(experiment.id) === selectedId ? ' sel' : ''}`}
                    onClick={() => setParam('exp', String(experiment.id))}
                  >
                    <div>
                      <div className="nm">{experiment.name}</div>
                      <div className="meta">
                        <span className="code">{experiment.code}</span>{' '}
                        {t('list.meta', {
                          minutes: format.number(experiment.duration_s / 60),
                          seed: experiment.seed,
                          created: format.dateTime(new Date(experiment.created_at), STAMP_SHORT),
                        })}
                      </div>
                    </div>
                    {badge && (
                      <span className={`win-badge${badge.mode === 'fixed' ? ' lose' : ''}`}>
                        {t(MODE_KEY[badge.mode])} {badge.change < 0 ? '▼' : '▲'}
                        {t('list.badgeWait', {
                          value: format.number(Math.abs(badge.change), NO_DP),
                        })}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        <div className="stackcol">
          {!selected ? (
            <section className="panel" aria-label={t('detail.title')}>
              <div className="panel-b">
                <div className="empty">{detailError ?? t('detail.choose')}</div>
              </div>
            </section>
          ) : (
            <>
              <section className="panel" aria-label={t('detail.title')}>
                <div className="panel-b" style={{ display: 'grid', gap: 12 }}>
                  <div className="dhead">
                    <div>
                      <h2>{selected.name}</h2>
                      <div className="meta">
                        <span className="code">{selected.code}</span>{' '}
                        {t('detail.meta', {
                          junction: selected.junction_name,
                          phases: selected.phase_count,
                          minutes: format.number(selected.duration_s / 60),
                          seed: selected.seed,
                        })}
                        {selected.created_by ? t('detail.by', { name: selected.created_by }) : ''}
                      </div>
                    </div>
                    <MiniDemand demand={selected.demand_profile} legs={selected.leg_names} />
                    <span className="sp" />
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button type="button" className="btn ghost" onClick={duplicate}>
                        {t('detail.duplicate')}
                      </button>
                      {isAdmin && (
                        <button
                          type="button"
                          className="btn"
                          disabled={running}
                          onClick={() => void rerun()}
                        >
                          {t('detail.rerun')}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() =>
                          downloadJson(`greenwave-experiment-${selected.id}.json`, selected)
                        }
                      >
                        {t('detail.exportJson')}
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() =>
                          downloadCsv(
                            `greenwave-experiment-${selected.id}.csv`,
                            runExportCsv(selected, t)
                          )
                        }
                      >
                        {t('detail.exportCsv')}
                      </button>
                    </div>
                  </div>

                  {aiRuns.length > 0 && (
                    <p className="note-line">
                      {t('detail.aiRuns', {
                        count: aiRuns.length,
                        ai: t(MODE_KEY.ai),
                        actuated: t(MODE_KEY.actuated),
                      })}
                    </p>
                  )}

                  {candidates.length > 1 && (
                    <div className="chips" role="group" aria-label={t('detail.compareAgainst')}>
                      {candidates.map((run) => (
                        <button
                          key={run.mode}
                          type="button"
                          className="chip-tog"
                          aria-pressed={compared?.mode === run.mode}
                          onClick={() => setComparedMode(run.mode)}
                        >
                          <i style={{ background: MODE_COLORS[run.mode] }} />
                          {t(MODE_KEY[run.mode])}
                        </button>
                      ))}
                    </div>
                  )}

                  {baseline && compared && (
                    <>
                      <div className="cmp">
                        {comparisons.map((comparison) => {
                          const decimals = comparison.metric.unit === 'veh' ? NO_DP : ONE_DP;
                          const unit =
                            comparison.metric.unit === 'veh' ? '' : t(comparison.metric.unitKey);
                          return (
                            <div key={comparison.metric.key} className="kpi">
                              <div className="lbl">{t(comparison.metric.labelKey)}</div>
                              <div className={`v ${comparison.better ? 'good' : 'hot'}`}>
                                {format.number(comparison.change / 100, SIGNED_PERCENT)}
                              </div>
                              <div className="vs">
                                <span>
                                  {t(MODE_KEY[baseline.mode])}{' '}
                                  {unit
                                    ? t('valueWithUnit', {
                                        value: format.number(comparison.baseline, decimals),
                                        unit,
                                      })
                                    : format.number(comparison.baseline, decimals)}
                                </span>
                                <span>
                                  {t(MODE_KEY[compared.mode])}{' '}
                                  {unit
                                    ? t('valueWithUnit', {
                                        value: format.number(comparison.candidate, decimals),
                                        unit,
                                      })
                                    : format.number(comparison.candidate, decimals)}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      {summary && (
                        <div className="verdict">
                          <b>{summary.head}</b> {summary.body}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </section>

              <div className="gridrow r-1-1">
                <section className="panel" aria-label={t('queueChart.title')}>
                  <div className="panel-h">
                    <span className="t">{t('queueChart.title')}</span>
                    <span className="r">{t('queueChart.subtitle')}</span>
                  </div>
                  <div className="panel-b">
                    {withSeries ? (
                      <div className="chartbox h240">
                        <ChartCanvas build={queueBuild} ariaLabel={t('queueChart.aria')} />
                      </div>
                    ) : (
                      <div className="empty">{t('queueChart.empty')}</div>
                    )}
                  </div>
                </section>
                <section className="panel" aria-label={t('scorecard.title')}>
                  <div className="panel-h">
                    <span className="t">{t('scorecard.title')}</span>
                    <span className="r">{t('scorecard.subtitle')}</span>
                  </div>
                  <div className="panel-b">
                    {baseline && compared ? (
                      <div className="chartbox h240">
                        <ChartCanvas build={radarBuild} ariaLabel={t('scorecard.aria')} />
                      </div>
                    ) : (
                      <div className="empty">{t('scorecard.empty')}</div>
                    )}
                  </div>
                </section>
              </div>

              <section className="panel" aria-label={t('servedChart.label')}>
                <div className="panel-h">
                  <span className="t">{t('servedChart.title')}</span>
                  <span className="r">{t('servedChart.subtitle')}</span>
                </div>
                <div className="panel-b">
                  {withSeries ? (
                    <div className="chartbox h200">
                      <ChartCanvas build={servedBuild} ariaLabel={t('servedChart.aria')} />
                    </div>
                  ) : (
                    <div className="empty">{t('queueChart.empty')}</div>
                  )}
                </div>
              </section>
            </>
          )}
        </div>
      </div>

      <p className="datanote">{t('note')}</p>
    </div>
  );
}
