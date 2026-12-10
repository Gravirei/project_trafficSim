'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Chart, ChartConfiguration, Plugin } from 'chart.js';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useSession } from '@/components/auth/SessionProvider';
import { ChartCanvas } from '@/components/charts/ChartCanvas';
import { alpha, type ChartColors } from '@/components/charts/theme';
import { fmtDay, fmtHour, fmtTime, fromLocalInput, num, toLocalInput } from '@/lib/format';
import type {
  ApiHistoryEvent,
  ApiHistoryRow,
  ApiJunction,
  ApiOverviewPoint,
} from '@/lib/api/types';
import { HistoryTable, rowWait } from './HistoryTable';
import { usePanel } from './usePanel';

const INTERVAL_COLOR: Record<string, string> = {
  G: '#3fcfb6',
  Y: '#f2c14b',
  R: '#e2588f',
  WALK: '#8fa2ff',
};
const INTERVAL_NAME: Record<string, string> = { G: 'green', Y: 'yellow', R: 'all-red' };
const LEG_COLORS = ['#8fa2ff', '#3fcfb6', '#f2c14b', '#e88ac6', '#b9b5f0'];

const WINDOWS = [
  { key: 5, label: '5 min' },
  { key: 15, label: '15 min' },
  { key: 30, label: '30 min' },
] as const;

const SPEEDS = [1, 4, 16] as const;

const SEVERITIES = [
  { key: 'critical', label: 'Critical', color: 'var(--jam)' },
  { key: 'warning', label: 'Warnings', color: 'var(--busy)' },
] as const;

/** 30 minutes at one snapshot every five seconds, plus headroom. */
const ROW_LIMIT = 360;

function isWindow(value: string | null): value is '5' | '15' | '30' {
  return value === '5' || value === '15' || value === '30';
}

/** One ribbon segment per run of consecutive snapshots in the same state. */
function ribbonSegments(rows: ApiHistoryRow[]) {
  const segments: Array<{ key: string; phase: number; interval: string; a: number; b: number }> =
    [];
  rows.forEach((row, i) => {
    const key = `${row.phase}${row.interval}`;
    const at = Date.parse(row.recorded_at);
    const last = segments[segments.length - 1];
    if (!last || last.key !== key) {
      segments.push({ key, phase: row.phase, interval: row.interval, a: at, b: at });
    }
    segments[segments.length - 1].b = Date.parse((rows[i + 1] ?? row).recorded_at);
  });
  return segments;
}

function MiniJunction({
  row,
  junction,
}: {
  row: ApiHistoryRow | null;
  junction: ApiJunction | null;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const g = canvas.getContext('2d');
    if (!g) return;
    const size = 300;
    const c = size / 2;
    g.clearRect(0, 0, size, size);
    if (!row || !junction) return;

    const style = getComputedStyle(canvas);
    const css = (name: string) => style.getPropertyValue(name).trim();
    const ink = css('--ink');
    const rule = css('--rule');

    const served = new Set((junction.phases[row.phase]?.moves ?? []).map(([leg]) => leg));
    const bearing: Record<string, number> = {
      N: -90,
      NE: -45,
      E: 0,
      SE: 45,
      S: 90,
      SW: 135,
      W: 180,
      NW: -135,
    };

    junction.leg_names.forEach((name, i) => {
      const angle = ((bearing[name.replace(/\d/, '')] ?? i * 90) * Math.PI) / 180;
      const ux = Math.cos(angle);
      const uy = Math.sin(angle);

      g.strokeStyle = rule;
      g.lineWidth = 34;
      g.beginPath();
      g.moveTo(c, c);
      g.lineTo(c + ux * 140, c + uy * 140);
      g.stroke();

      const queue = row.queues[i] ?? 0;
      const length = Math.min(110, queue * 6);
      g.strokeStyle = queue > 12 ? '#e2588f' : queue > 6 ? '#f2c14b' : '#3fcfb6';
      g.lineWidth = 14;
      g.beginPath();
      g.moveTo(c + ux * 30, c + uy * 30);
      g.lineTo(c + ux * (30 + length), c + uy * (30 + length));
      g.stroke();

      g.fillStyle = served.has(i) ? (INTERVAL_COLOR[row.interval] ?? '#8a93c9') : '#e2588f';
      g.fillRect(c + ux * 26 - 7, c + uy * 26 - 7, 14, 14);

      g.fillStyle = ink;
      g.font = "700 18px 'JetBrains Mono', monospace";
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(name, c + ux * 128, c + uy * 128 + (uy > 0.5 ? -6 : 0));
    });

    g.fillStyle = css('--ink-2');
    g.fillRect(c - 16, c - 16, 32, 32);
  }, [row, junction]);

  return (
    <div className="mini-j">
      <canvas ref={ref} width={300} height={300} aria-hidden="true" />
    </div>
  );
}

export function HistoryView() {
  const { api, status } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const ready = status === 'ready';

  const [junctions, setJunctions] = useState<ApiJunction[]>([]);
  const [pos, setPos] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(4);

  useEffect(() => {
    if (!ready) return;
    api
      .getJunctions()
      .then((rows) => setJunctions([...rows].sort((a, b) => a.code.localeCompare(b.code))))
      .catch(() => setJunctions([]));
  }, [api, ready]);

  const setParams = useCallback(
    (patch: Record<string, string | null>) => {
      const next = new URLSearchParams(params.toString());
      for (const [key, value] of Object.entries(patch)) {
        if (value === null || value === '') next.delete(key);
        else next.set(key, value);
      }
      const query = next.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [params, pathname, router]
  );

  const setParam = useCallback(
    (key: string, value: string | null) => setParams({ [key]: value }),
    [setParams]
  );

  const winParam = params.get('win');
  const win = isWindow(winParam) ? Number(winParam) : 15;
  const junctionId = params.get('junction') || junctions[0]?.id || '';
  const fromParam = params.get('from');
  const sevParam = params.get('sev');
  const search = params.get('q') ?? '';

  // The window is [from, from + win]. Reading the clock during render would
  // change the filter on every render and refetch forever, so the fallback is
  // taken once and the first render writes it into the URL.
  const [initialFrom] = useState(() => new Date(Date.now() - 15 * 60_000).toISOString());
  const fromIso = fromParam ?? initialFrom;

  useEffect(() => {
    if (!fromParam) setParam('from', initialFrom);
  }, [fromParam, initialFrom, setParam]);
  const toIso = useMemo(
    () => new Date(Date.parse(fromIso) + win * 60_000).toISOString(),
    [fromIso, win]
  );

  const severities = useMemo(() => {
    if (!sevParam) return ['critical', 'warning'];
    return sevParam.split(',').filter(Boolean);
  }, [sevParam]);

  const loadJunction = useCallback(
    () => (junctionId ? api.getJunction(junctionId) : Promise.resolve(null)),
    [api, junctionId]
  );
  const loadRows = useCallback(
    () =>
      junctionId
        ? api.getHistory({ junctionId, from: fromIso, to: toIso, limit: ROW_LIMIT })
        : Promise.resolve({ data: [] as ApiHistoryRow[], meta: null }),
    [api, junctionId, fromIso, toIso]
  );
  const loadOverview = useCallback(
    () => (junctionId ? api.getHistoryOverview(junctionId, 24) : Promise.resolve([])),
    [api, junctionId]
  );
  const loadEvents = useCallback(
    () =>
      junctionId
        ? api.getHistoryEvents({ junctionId, limit: 400 })
        : Promise.resolve([] as ApiHistoryEvent[]),
    [api, junctionId]
  );

  const junction = usePanel<ApiJunction | null>(loadJunction, ready && Boolean(junctionId));
  const snapshots = usePanel<{ data: ApiHistoryRow[] }>(loadRows, ready && Boolean(junctionId));
  const overview = usePanel<ApiOverviewPoint[]>(loadOverview, ready && Boolean(junctionId));
  const events = usePanel<ApiHistoryEvent[]>(loadEvents, ready && Boolean(junctionId));

  const rows = useMemo(
    () =>
      [...(snapshots.data?.data ?? [])].sort((a, b) => a.recorded_at.localeCompare(b.recorded_at)),
    [snapshots.data]
  );

  const legs = useMemo(() => junction.data?.leg_names ?? [], [junction.data]);
  const phases = useMemo(() => junction.data?.phases ?? [], [junction.data]);

  const index =
    rows.length > 0 ? Math.min(rows.length - 1, Math.round(pos * (rows.length - 1))) : 0;
  const current = rows[index] ?? null;

  /** Where the playhead should land once a window it asked for has loaded. */
  const pendingAt = useRef<number | null>(null);

  const jumpTo = useCallback(
    (at: string) => {
      const target = Date.parse(at);
      setPlaying(false);
      const first = rows.length > 0 ? Date.parse(rows[0].recorded_at) : 0;
      if (rows.length > 1 && target >= first) {
        const at2 = rows.findIndex((row) => Date.parse(row.recorded_at) >= target);
        setPos((at2 < 0 ? rows.length - 1 : at2) / (rows.length - 1));
        return;
      }
      // Before the loaded window: move the window there, and land the
      // playhead on the first snapshot at or after it once it arrives.
      pendingAt.current = target;
      setParam('from', new Date(target).toISOString());
    },
    [rows, setParam]
  );

  // A new set of snapshots means a new window: either the playhead is waiting
  // for a jump to land, or it goes back to the end.
  useEffect(() => {
    const target = pendingAt.current;
    pendingAt.current = null;
    if (target !== null && rows.length > 1) {
      const at = rows.findIndex((row) => Date.parse(row.recorded_at) >= target);
      setPos(at < 0 ? 1 : at / (rows.length - 1));
      return;
    }
    setPos(1);
    setPlaying(false);
  }, [rows]);

  // Replay runs over the snapshots already fetched; nothing polls while it plays.
  useEffect(() => {
    if (!playing || rows.length < 2) return;
    let frame = 0;
    let last = performance.now();
    const span = win * 60;
    const tick = (now: number) => {
      setPos((prev) => {
        const next = prev + (((now - last) / 1000) * speed) / span;
        return next >= 1 ? 1 : next;
      });
      last = now;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, rows.length, speed, win]);

  useEffect(() => {
    if (playing && pos >= 1) setPlaying(false);
  }, [playing, pos]);

  const segments = useMemo(() => ribbonSegments(rows), [rows]);
  const greens = segments.filter((s) => s.interval === 'G').length;
  const span =
    rows.length > 1
      ? Date.parse(rows[rows.length - 1].recorded_at) - Date.parse(rows[0].recorded_at)
      : 1;

  const queueChartRef = useRef<Chart | null>(null);
  const posRef = useRef(pos);
  posRef.current = pos;

  const queueBuild = useCallback(
    (c: ChartColors): ChartConfiguration => ({
      type: 'line',
      data: {
        labels: rows.map((row) => fmtTime(row.recorded_at).slice(-8)),
        datasets: legs.map((leg, i) => ({
          label: `${leg} approach`,
          data: rows.map((row) => row.queues[i] ?? 0),
          borderColor: LEG_COLORS[i % LEG_COLORS.length],
          backgroundColor: alpha(LEG_COLORS[i % LEG_COLORS.length], 0.55),
          fill: true,
          stack: 'q',
          pointRadius: 0,
          borderWidth: 1,
          tension: 0.2,
        })),
      },
      options: {
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { position: 'top', align: 'end' } },
        scales: {
          x: { grid: { display: false }, ticks: { maxTicksLimit: 10, maxRotation: 0 } },
          y: {
            stacked: true,
            grid: { color: c.rule2 },
            title: { display: true, text: 'queued vehicles' },
          },
        },
      },
      plugins: [
        {
          id: 'cursor',
          afterDatasetsDraw(chart) {
            const {
              ctx,
              chartArea: area,
              scales: { x },
            } = chart;
            const px = x.getPixelForValue(
              Math.round(posRef.current * Math.max(0, rows.length - 1))
            );
            ctx.save();
            ctx.fillStyle = c.ink;
            ctx.fillRect(px - 1, area.top, 2, area.bottom - area.top);
            ctx.restore();
          },
        } satisfies Plugin,
      ],
    }),
    [rows, legs]
  );

  useEffect(() => {
    queueChartRef.current?.draw();
  }, [pos]);

  const overviewPoints = useMemo(() => overview.data ?? [], [overview.data]);
  const shade = useMemo<Plugin>(
    () => ({
      id: 'shade',
      beforeDatasetsDraw(chart) {
        if (overviewPoints.length === 0) return;
        const {
          ctx,
          chartArea: area,
          scales: { x },
        } = chart;
        const from = Date.parse(fromIso);
        const to = Date.parse(toIso);
        let i0 = overviewPoints.findIndex((p) => Date.parse(p.t) >= from);
        if (i0 < 0) i0 = overviewPoints.length - 1;
        const x0 = x.getPixelForValue(Math.max(0, i0 - 1));
        const x1 = x.getPixelForValue(
          Math.min(
            overviewPoints.length - 1,
            overviewPoints.findIndex((p) => Date.parse(p.t) >= to)
          )
        );
        const right = x1 > x0 ? x1 : area.right;
        ctx.save();
        ctx.fillStyle = 'rgba(63,207,182,.16)';
        ctx.fillRect(x0, area.top, right - x0, area.bottom - area.top);
        ctx.strokeStyle = '#3fcfb6';
        ctx.lineWidth = 2;
        ctx.strokeRect(x0, area.top, right - x0, area.bottom - area.top);
        ctx.restore();
      },
    }),
    [overviewPoints, fromIso, toIso]
  );

  const overviewBuild = useCallback(
    (c: ChartColors): ChartConfiguration => ({
      type: 'line',
      data: {
        labels: overviewPoints.map((p) => fmtHour(p.t)),
        datasets: [
          {
            label: 'avg queue',
            data: overviewPoints.map((p) => p.avgQueue),
            borderColor: c.mint,
            backgroundColor: alpha(c.mint, 0.15),
            fill: true,
            pointRadius: 0,
            borderWidth: 1.5,
            tension: 0.2,
            yAxisID: 'y',
          },
          {
            label: 'avg wait (s)',
            data: overviewPoints.map((p) => p.avgWait),
            borderColor: c.amber,
            pointRadius: 0,
            borderWidth: 1.5,
            tension: 0.2,
            yAxisID: 'y2',
          },
        ],
      },
      options: {
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { position: 'top', align: 'end' } },
        onClick: (_event, elements) => {
          const hit = elements[0];
          if (hit) jumpTo(overviewPoints[hit.index].t);
        },
        scales: {
          x: { grid: { display: false }, ticks: { maxTicksLimit: 14, maxRotation: 0 } },
          y: { grid: { color: c.rule2 }, title: { display: true, text: 'queue' } },
          y2: {
            position: 'right',
            grid: { display: false },
            title: { display: true, text: 'wait s' },
          },
        },
      },
      plugins: [shade],
    }),
    [overviewPoints, shade, jumpTo]
  );

  const filteredEvents = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (events.data ?? []).filter((event) => {
      if (!severities.includes(event.severity)) return false;
      if (!needle) return true;
      return `${event.title} ${event.detail ?? ''} ${event.rule ?? ''} ${event.tag ?? ''}`
        .toLowerCase()
        .includes(needle);
    });
  }, [events.data, severities, search]);

  const groupedEvents = useMemo(() => {
    const groups: Array<{ day: string; items: ApiHistoryEvent[] }> = [];
    for (const event of filteredEvents) {
      const day = fmtDay(event.at);
      const last = groups[groups.length - 1];
      if (last && last.day === day) last.items.push(event);
      else groups.push({ day, items: [event] });
    }
    return groups;
  }, [filteredEvents]);

  const selected = junction.data;
  const totalQueued = current ? current.queues.reduce((sum, q) => sum + q, 0) : 0;
  const longest = current ? current.queues.indexOf(Math.max(...current.queues)) : -1;
  const wait = current ? rowWait(current) : null;

  const exportUrl = useMemo(() => {
    const base = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
    const query = new URLSearchParams({
      junction_id: junctionId,
      from: fromIso,
      to: toIso,
      limit: '500',
      page: '1',
    });
    return `${base}/api/history/export?${query.toString()}`;
  }, [junctionId, fromIso, toIso]);

  return (
    <div className="content">
      <div className="pagehead">
        <div>
          <div className="crumb">Operations · Rajshahi network</div>
          <h1>History</h1>
        </div>
      </div>

      <section className="filterbar" aria-label="Filters">
        <label className="fld">
          <span className="lbl">Junction</span>
          <select value={junctionId} onChange={(e) => setParam('junction', e.target.value)}>
            {junctions.map((j) => (
              <option key={j.id} value={j.id}>
                {j.code} · {j.name}
              </option>
            ))}
          </select>
        </label>
        <div className="seg" role="group" aria-label="Window">
          {WINDOWS.map((option) => (
            <button
              key={option.key}
              type="button"
              aria-pressed={win === option.key}
              onClick={() =>
                // Keep the end of the window where it was, the way the demo does.
                setParams({
                  from: new Date(Date.parse(fromIso) + (win - option.key) * 60_000).toISOString(),
                  win: String(option.key),
                })
              }
            >
              {option.label}
            </button>
          ))}
        </div>
        <label className="fld">
          <span className="lbl">From</span>
          <input
            type="datetime-local"
            value={toLocalInput(fromIso)}
            onChange={(e) => {
              if (!e.target.value) return;
              setParam('from', fromLocalInput(e.target.value));
            }}
          />
        </label>
        <div className="chips" role="group" aria-label="Show">
          {SEVERITIES.map((severity) => (
            <button
              key={severity.key}
              type="button"
              className="chip-tog"
              aria-pressed={severities.includes(severity.key)}
              onClick={() => {
                const on = severities.includes(severity.key);
                const next = on
                  ? severities.filter((s) => s !== severity.key)
                  : [...severities, severity.key];
                setParam('sev', next.length === SEVERITIES.length ? null : next.join(','));
              }}
            >
              <i style={{ background: severity.color }} />
              {severity.label}
            </button>
          ))}
        </div>
        <span className="sp" />
        <label className="fld">
          <input
            type="search"
            placeholder="Search events…"
            aria-label="Search events"
            value={search}
            onChange={(e) => setParam('q', e.target.value)}
          />
        </label>
      </section>

      <section className="panel" aria-label="Overview">
        <div className="panel-h">
          <span className="t">Overview</span>
          <span className="r">
            {selected ? `${selected.code} · ` : ''}last 24 h in 5-min buckets · shaded = inspected
            window · click to jump
          </span>
        </div>
        <div className="panel-b">
          {overview.error ? (
            <div className="empty">
              <p>{overview.error}</p>
              <button type="button" className="btn ghost" onClick={overview.reload}>
                Retry
              </button>
            </div>
          ) : overview.loading && !overview.data ? (
            <div className="skeleton" />
          ) : overviewPoints.length === 0 ? (
            <div className="empty">No data in this window</div>
          ) : (
            <div className="chartbox h200">
              <ChartCanvas build={overviewBuild} ariaLabel="Queue and wait over the last day" />
            </div>
          )}
        </div>
      </section>

      <div className="gridrow r-2-1">
        <div className="stackcol">
          <section className="panel" aria-label="Signal timeline">
            <div className="panel-h">
              <span className="t">Signal timeline</span>
              <span className="r">
                {rows.length} snapshots · {greens} greens · {win} min
              </span>
            </div>
            <div className="panel-b">
              {snapshots.error ? (
                <div className="empty">
                  <p>{snapshots.error}</p>
                  <button type="button" className="btn ghost" onClick={snapshots.reload}>
                    Retry
                  </button>
                </div>
              ) : snapshots.loading && !snapshots.data ? (
                <div className="skeleton" />
              ) : rows.length === 0 ? (
                <div className="empty">No data in this window</div>
              ) : (
                <>
                  <div
                    className="ribbon"
                    onClick={(event) => {
                      const box = event.currentTarget.getBoundingClientRect();
                      setPlaying(false);
                      setPos(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)));
                    }}
                  >
                    <span className="lab" style={{ top: 3 }}>
                      Phase
                    </span>
                    {segments.map((segment) => (
                      <div
                        key={`${segment.key}-${segment.a}`}
                        className="rs"
                        title={`${phases[segment.phase]?.name ?? `P${segment.phase + 1}`} · ${
                          INTERVAL_NAME[segment.interval] ?? segment.interval
                        } · ${fmtTime(new Date(segment.a).toISOString())} (${Math.round(
                          (segment.b - segment.a) / 1000
                        )} s)`}
                        style={{
                          left: `${((segment.a - Date.parse(rows[0].recorded_at)) / span) * 100}%`,
                          width: `${((segment.b - segment.a) / span) * 100}%`,
                          top: 16,
                          height: 34,
                          background: INTERVAL_COLOR[segment.interval] ?? '#8a93c9',
                        }}
                      >
                        {segment.interval === 'G' && (segment.b - segment.a) / span > 0.03
                          ? `P${segment.phase + 1}`
                          : ''}
                      </div>
                    ))}
                    {current && (
                      <div
                        className="playhead"
                        data-t={fmtTime(current.recorded_at).slice(-8)}
                        style={{ left: `${pos * 100}%` }}
                      />
                    )}
                  </div>
                  <div className="chartbox h240" style={{ marginTop: 8 }}>
                    <ChartCanvas
                      build={queueBuild}
                      instanceRef={queueChartRef}
                      ariaLabel="Queue per approach"
                    />
                  </div>
                  <div className="replay">
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        if (playing) return setPlaying(false);
                        if (pos >= 0.999) setPos(0);
                        setPlaying(true);
                      }}
                    >
                      {playing ? '❚❚ Pause' : '▶ Play'}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={Math.round(pos * 100)}
                      aria-label="Replay position"
                      onChange={(e) => {
                        setPlaying(false);
                        setPos(Number(e.target.value) / 100);
                      }}
                    />
                    <div className="seg sm" role="group" aria-label="Replay speed">
                      {SPEEDS.map((value) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={speed === value}
                          onClick={() => setSpeed(value)}
                        >
                          {value}×
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
          </section>

          <section className="panel" aria-label="State at the playhead">
            <div className="panel-h">
              <span className="t">At {current ? fmtTime(current.recorded_at) : '—'}</span>
              <span className="r">
                {current && <span className={`chip ${current.mode}`}>{current.mode}</span>}
              </span>
            </div>
            <div className="panel-b snapshot">
              <MiniJunction row={current} junction={selected ?? null} />
              <div className="snap-facts">
                <div>
                  <div className="lbl">Signal</div>
                  <div className="v">
                    {current ? (
                      <span className={`sigpill ${current.interval}`}>
                        P{current.phase + 1} {INTERVAL_NAME[current.interval] ?? current.interval}
                      </span>
                    ) : (
                      '—'
                    )}
                  </div>
                </div>
                <div>
                  <div className="lbl">Phase</div>
                  <div className="v" style={{ fontSize: 13 }}>
                    {current ? (phases[current.phase]?.name ?? `P${current.phase + 1}`) : '—'}
                  </div>
                </div>
                <div>
                  <div className="lbl">Queued</div>
                  <div className="v">{totalQueued}</div>
                </div>
                <div>
                  <div className="lbl">Longest approach</div>
                  <div className="v">
                    {current && longest >= 0
                      ? `${legs[longest] ?? '?'} · ${current.queues[longest]}`
                      : '—'}
                  </div>
                </div>
                <div>
                  <div className="lbl">Avg wait</div>
                  <div
                    className="v"
                    title={
                      wait?.windowed ? undefined : 'Running average since the simulator started'
                    }
                  >
                    {wait ? `${wait.value.toFixed(1)} s` : '—'}
                  </div>
                </div>
                <div>
                  <div className="lbl">Served (counter)</div>
                  <div className="v">{current ? num(current.served) : '—'}</div>
                </div>
              </div>
            </div>
          </section>
        </div>

        <section className="panel" aria-label="Events">
          <div className="panel-h">
            <span className="t">Events</span>
            <span className="r">
              {filteredEvents.length} for {selected?.code ?? '—'}
            </span>
          </div>
          <div className="panel-b events">
            {events.error ? (
              <div className="empty">
                <p>{events.error}</p>
                <button type="button" className="btn ghost" onClick={events.reload}>
                  Retry
                </button>
              </div>
            ) : events.loading && !events.data ? (
              <div className="skeleton" />
            ) : groupedEvents.length === 0 ? (
              <div className="empty">No events match.</div>
            ) : (
              groupedEvents.map((group) => (
                <div key={group.day} style={{ display: 'contents' }}>
                  <span className="ev" style={{ cursor: 'default' }}>
                    <span className="day">{group.day}</span>
                  </span>
                  {group.items.map((event) => (
                    <button
                      key={`${event.kind}-${event.id}`}
                      type="button"
                      className="ev"
                      onClick={() => jumpTo(event.at)}
                    >
                      <span className="tm">{fmtHour(event.at)}</span>
                      <span>
                        <b>
                          <span className={`sev ${event.severity}`} />
                          {event.title}
                        </b>
                        <span className="d">
                          {event.detail ?? event.rule ?? event.tag}
                          {event.resolvedAt
                            ? ` · resolved ${fmtHour(event.resolvedAt)}`
                            : event.state
                              ? ` · ${event.state}`
                              : ''}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      <section className="panel" aria-label="Snapshots">
        {snapshots.error ? (
          <div className="panel-b">
            <div className="empty">
              <p>{snapshots.error}</p>
              <button type="button" className="btn ghost" onClick={snapshots.reload}>
                Retry
              </button>
            </div>
          </div>
        ) : rows.length === 0 ? (
          <div className="panel-b">
            <div className="empty">No data in this window</div>
          </div>
        ) : (
          <HistoryTable
            rows={rows}
            legs={legs}
            selectedAt={current?.recorded_at ?? null}
            onSelect={(recordedAt) => {
              setPlaying(false);
              const at = rows.findIndex((row) => row.recorded_at === recordedAt);
              if (at >= 0 && rows.length > 1) setPos(at / (rows.length - 1));
            }}
            exportUrl={exportUrl}
          />
        )}
      </section>

      <p className="datanote">
        Snapshots are one every five seconds. Average wait is the mean of the vehicles served since
        the previous snapshot; a row marked * predates the windowed columns and shows the running
        average since the simulator started instead.
      </p>
    </div>
  );
}
