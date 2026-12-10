'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ChartConfiguration } from 'chart.js';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useSession } from '@/components/auth/SessionProvider';
import { ChartCanvas } from '@/components/charts/ChartCanvas';
import { MODE_COLORS, alpha, type ChartColors } from '@/components/charts/theme';
import { fmtTimeShort, pct } from '@/lib/format';
import type {
  ApiExperiment,
  ApiExperimentMode,
  ApiExperimentSummary,
  ApiJunction,
} from '@/lib/api/types';
import {
  METRICS,
  baselineRun,
  candidateRuns,
  compareRuns,
  hasSeries,
  offlineAiRuns,
  score,
  seriesLabel,
  verdict,
  winnerBadge,
} from './experimentCompare';
import { downloadCsv, csvRow } from './csv';
import { expectedLoad } from './load';

const DURATIONS = [
  { key: 300, label: '5 min' },
  { key: 900, label: '15 min' },
  { key: 1800, label: '30 min' },
  { key: 3600, label: '60 min' },
] as const;

/** The only modes an offline run can actually execute. */
const FORM_MODES: ApiExperimentMode[] = ['fixed', 'actuated', 'ai', 'manual'];

const DEFAULT_DEMAND = 20;

function modeLabel(mode: ApiExperimentMode): string {
  return mode === 'actuated' ? 'adaptive' : mode;
}

function runExportCsv(experiment: ApiExperiment): string {
  const header = csvRow([
    'mode',
    'served',
    'avg_wait_s',
    'p95_queue',
    'peak_queue',
    'longest_wait_s',
    'throughput_per_min',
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
  const max = Math.max(1, ...demand);
  return (
    <div>
      <div className="lbl" style={{ marginBottom: 4 }}>
        Demand
      </div>
      <div className="demand-mini">
        {demand.map((value, i) => (
          <div
            key={i}
            style={{ height: `${(value / max) * 100}%` }}
            title={`${legs[i] ?? `approach ${i + 1}`} approach: ${value}`}
          >
            {legs[i] ?? i + 1}
          </div>
        ))}
      </div>
    </div>
  );
}

export function ExperimentView() {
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
      setListError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setLoadingList(false);
    }
  }, [api, ready]);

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
        if (!cancelled) setDetailError(err instanceof Error ? err.message : 'Request failed');
      });
    return () => {
      cancelled = true;
    };
  }, [api, ready, selectedId]);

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

  const load = useMemo(() => expectedLoad(demand), [demand]);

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
      setFormError(err instanceof Error ? err.message : 'Request failed');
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
      setDetailError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setRunning(false);
    }
  }

  function duplicate() {
    if (!selected) return;
    setName(`${selected.name} (copy)`);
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
          { label: 'avg wait', data: summaryRows.map((r) => r.wait), backgroundColor: c.amber },
          { label: 'P95 queue', data: summaryRows.map((r) => r.p95), backgroundColor: c.pink },
          {
            label: 'throughput',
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
              label: (item) => {
                const value = item.parsed.y ?? 0;
                return ` ${item.dataset.label}: ${value > 0 ? '+' : ''}${value.toFixed(1)}%`;
              },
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
            ticks: { callback: (v) => `${v}%` },
            title: { display: true, text: 'adaptive vs fixed' },
          },
        },
      },
    }),
    [summaryRows, setParam]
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
    () => (selected && baseline && compared ? verdict(selected, baseline, compared) : null),
    [selected, baseline, compared]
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
        labels: (seriesRuns[0]?.series ?? []).map((p) => seriesLabel(p.t)),
        datasets: seriesRuns.map((run) => ({
          label: modeLabel(run.mode),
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
            title: { display: true, text: 'min:s' },
          },
          y: { beginAtZero: true, grid: { color: c.rule2 } },
        },
      },
    }),
    [seriesRuns]
  );

  const radarBuild = useCallback(
    (c: ChartColors): ChartConfiguration => ({
      type: 'radar',
      data: {
        labels: METRICS.map((m) => m.label),
        datasets: seriesRuns.map((run) => ({
          label: modeLabel(run.mode),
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
    [seriesRuns, baseline]
  );

  const servedBuild = useCallback(
    (c: ChartColors): ChartConfiguration => ({
      type: 'line',
      data: {
        labels: (seriesRuns[0]?.series ?? []).map((p) => seriesLabel(p.t)),
        datasets: seriesRuns.map((run) => ({
          label: modeLabel(run.mode),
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
    [seriesRuns]
  );

  return (
    <div className="content">
      <div className="pagehead">
        <div>
          <div className="crumb">Operations · Rajshahi network</div>
          <h1>Experiments</h1>
        </div>
      </div>

      <section className="panel" aria-label="Across experiments">
        <div className="panel-h">
          <span className="t">Adaptive vs fixed across experiments</span>
          <span className="r">
            change in each metric, adaptive relative to fixed · same seed per experiment
          </span>
        </div>
        <div className="panel-b">
          {listError ? (
            <div className="empty">
              <p>{listError}</p>
              <button type="button" className="btn ghost" onClick={() => void loadList()}>
                Retry
              </button>
            </div>
          ) : loadingList && experiments.length === 0 ? (
            <div className="skeleton" />
          ) : summaryRows.length === 0 ? (
            <div className="empty">No experiment compares fixed against adaptive yet.</div>
          ) : (
            <div className="chartbox h200">
              <ChartCanvas
                build={summaryBuild}
                ariaLabel="Adaptive versus fixed across experiments"
              />
            </div>
          )}
        </div>
      </section>

      <div className="gridrow r-1-2">
        <div className="stackcol">
          <section className="panel builder" aria-label="New experiment">
            <div className="panel-h">
              <span className="t">New experiment</span>
            </div>
            <div className="panel-b">
              <label className="fld">
                <span className="lbl">Name</span>
                <input value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <div className="gridrow r-1-1" style={{ gap: 10 }}>
                <label className="fld">
                  <span className="lbl">Junction</span>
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
                  <span className="lbl">Duration</span>
                  <select value={durationS} onChange={(e) => setDurationS(Number(e.target.value))}>
                    {DURATIONS.map((d) => (
                      <option key={d.key} value={d.key}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="fld">
                <span className="lbl">
                  Seed{' '}
                  <span
                    className="faint"
                    style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 400 }}
                  >
                    · same seed = same arrivals for every mode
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
                    title="Random seed"
                    aria-label="Random seed"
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
                  Demand per approach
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
                        aria-label={`${leg} approach demand`}
                        onChange={(e) => {
                          const next = [...demand];
                          next[i] = Number(e.target.value);
                          setDemand(next);
                        }}
                      />
                      <span>{demand[i] ?? DEFAULT_DEMAND}</span>
                    </label>
                  ))}
                  {legs.length === 0 && (
                    <span className="faint" style={{ fontSize: 11 }}>
                      Choose a junction to set its approaches.
                    </span>
                  )}
                </div>
              </div>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span className="lbl">Expected load</span>
                  <span className="mono">{Math.round(load.load * 100)}% of capacity</span>
                </div>
                <div
                  className="gauge"
                  title="Total arrival rate against what this junction can discharge (85% marker = practical limit)"
                >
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
                  Modes
                </div>
                <div className="modepick">
                  {FORM_MODES.map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      className="chip-tog"
                      aria-pressed={modes.includes(mode)}
                      disabled={mode === 'ai'}
                      title={
                        mode === 'ai'
                          ? 'Needs the live AI reviewer; offline runs would match actuated.'
                          : undefined
                      }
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
                      {mode}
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
                {running ? 'Running…' : 'Run experiment'}
              </button>
              {running && (
                <div>
                  <div className="faint" style={{ fontSize: 12 }}>
                    Running {modes.map(modeLabel).join(' vs ')} on {formJunction?.code ?? '—'}…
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

          <section className="panel" aria-label="Experiments">
            <div className="panel-h">
              <span className="t">Experiments</span>
              <span className="r">{experiments.length} · newest first</span>
            </div>
            <div className="panel-b rows exlist">
              {experiments.length === 0 && !loadingList && (
                <div className="empty">No experiments yet.</div>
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
                        <span className="code">{experiment.code}</span> {experiment.duration_s / 60}{' '}
                        min · seed {experiment.seed} · {fmtTimeShort(experiment.created_at)}
                      </div>
                    </div>
                    {badge && (
                      <span className={`win-badge${badge.mode === 'fixed' ? ' lose' : ''}`}>
                        {badge.mode === 'actuated' ? 'Adaptive' : 'Fixed'}{' '}
                        {badge.change < 0 ? '▼' : '▲'}
                        {Math.abs(badge.change).toFixed(0)}% wait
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
            <section className="panel" aria-label="Experiment detail">
              <div className="panel-b">
                <div className="empty">
                  {detailError ?? 'Choose an experiment to see how its modes compared.'}
                </div>
              </div>
            </section>
          ) : (
            <>
              <section className="panel" aria-label="Experiment detail">
                <div className="panel-b" style={{ display: 'grid', gap: 12 }}>
                  <div className="dhead">
                    <div>
                      <h2>{selected.name}</h2>
                      <div className="meta">
                        <span className="code">{selected.code}</span> {selected.junction_name} ·{' '}
                        {selected.phase_count} phases · {selected.duration_s / 60} min simulated ·
                        seed <span className="mono">{selected.seed}</span>
                        {selected.created_by ? ` · by ${selected.created_by}` : ''}
                      </div>
                    </div>
                    <MiniDemand demand={selected.demand_profile} legs={selected.leg_names} />
                    <span className="sp" />
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button type="button" className="btn ghost" onClick={duplicate}>
                        Duplicate &amp; edit
                      </button>
                      {isAdmin && (
                        <button
                          type="button"
                          className="btn"
                          disabled={running}
                          onClick={() => void rerun()}
                        >
                          Re-run
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() =>
                          downloadJson(`greenwave-experiment-${selected.id}.json`, selected)
                        }
                      >
                        Export JSON
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() =>
                          downloadCsv(
                            `greenwave-experiment-${selected.id}.csv`,
                            runExportCsv(selected)
                          )
                        }
                      >
                        Export CSV
                      </button>
                    </div>
                  </div>

                  {aiRuns.length > 0 && (
                    <p className="note-line">
                      {aiRuns.length} run{aiRuns.length === 1 ? '' : 's'} stored with ai mode are
                      the same as actuated (offline): an offline run never calls the AI reviewer.
                    </p>
                  )}

                  {candidates.length > 1 && (
                    <div className="chips" role="group" aria-label="Compare against fixed">
                      {candidates.map((run) => (
                        <button
                          key={run.mode}
                          type="button"
                          className="chip-tog"
                          aria-pressed={compared?.mode === run.mode}
                          onClick={() => setComparedMode(run.mode)}
                        >
                          <i style={{ background: MODE_COLORS[run.mode] }} />
                          {modeLabel(run.mode)}
                        </button>
                      ))}
                    </div>
                  )}

                  {baseline && compared && (
                    <>
                      <div className="cmp">
                        {comparisons.map((comparison) => (
                          <div key={comparison.metric.key} className="kpi">
                            <div className="lbl">{comparison.metric.label}</div>
                            <div className={`v ${comparison.better ? 'good' : 'hot'}`}>
                              {comparison.change > 0 ? '+' : ''}
                              {comparison.change.toFixed(0)}%
                            </div>
                            <div className="vs">
                              <span>
                                {modeLabel(baseline.mode)}{' '}
                                {comparison.baseline.toFixed(
                                  comparison.metric.unit === 'veh' ? 0 : 1
                                )}
                                {comparison.metric.unit === 'veh'
                                  ? ''
                                  : comparison.metric.unit === 's'
                                    ? ' s'
                                    : comparison.metric.unit}
                              </span>
                              <span>
                                {modeLabel(compared.mode)}{' '}
                                {comparison.candidate.toFixed(
                                  comparison.metric.unit === 'veh' ? 0 : 1
                                )}
                                {comparison.metric.unit === 'veh'
                                  ? ''
                                  : comparison.metric.unit === 's'
                                    ? ' s'
                                    : comparison.metric.unit}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                      {summary && (
                        <div className="verdict">
                          <b>
                            {modeLabel(compared.mode) === 'adaptive'
                              ? 'Adaptive'
                              : modeLabel(compared.mode)}{' '}
                            wins on {summary.wins} of {summary.total} metrics.
                          </b>{' '}
                          {summary.text.replace(/^[^.]+\.\s*/, '')}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </section>

              <div className="gridrow r-1-1">
                <section className="panel" aria-label="Queue over time">
                  <div className="panel-h">
                    <span className="t">Queue over time</span>
                    <span className="r">vehicles waiting, every 15 s</span>
                  </div>
                  <div className="panel-b">
                    {withSeries ? (
                      <div className="chartbox h240">
                        <ChartCanvas build={queueBuild} ariaLabel="Queue over time" />
                      </div>
                    ) : (
                      <div className="empty">
                        No time series for this run (recorded before the series was stored).
                      </div>
                    )}
                  </div>
                </section>
                <section className="panel" aria-label="Scorecard">
                  <div className="panel-h">
                    <span className="t">Scorecard</span>
                    <span className="r">0–100, higher is better</span>
                  </div>
                  <div className="panel-b">
                    {baseline && compared ? (
                      <div className="chartbox h240">
                        <ChartCanvas build={radarBuild} ariaLabel="Scorecard" />
                      </div>
                    ) : (
                      <div className="empty">Nothing to compare.</div>
                    )}
                  </div>
                </section>
              </div>

              <section className="panel" aria-label="Cumulative throughput">
                <div className="panel-h">
                  <span className="t">Vehicles served</span>
                  <span className="r">cumulative</span>
                </div>
                <div className="panel-b">
                  {withSeries ? (
                    <div className="chartbox h200">
                      <ChartCanvas build={servedBuild} ariaLabel="Vehicles served" />
                    </div>
                  ) : (
                    <div className="empty">
                      No time series for this run (recorded before the series was stored).
                    </div>
                  )}
                </div>
              </section>
            </>
          )}
        </div>
      </div>

      <p className="datanote">
        Every run is the same demand through the same seed, so the arrivals are identical and the
        controller is the only variable. AI mode is left out: an offline run never calls the AI
        reviewer, so today it would be identical to actuated. Expected load is an estimate for
        guidance and never blocks a run.
      </p>
    </div>
  );
}
