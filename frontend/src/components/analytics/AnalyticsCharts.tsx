'use client';

import { useCallback } from 'react';
import type { ChartConfiguration } from 'chart.js';
import { ChartCanvas } from '@/components/charts/ChartCanvas';
import { MODE_COLORS, RULE_COLORS, alpha, type ChartColors } from '@/components/charts/theme';
import { fmtHour, num } from '@/lib/format';
import type { ApiAlertsByHour, ApiJunctionStat, ApiModeWait } from '@/lib/api/types';

export type RankKey = 'avgWait' | 'p95Queue' | 'avgQueue';

const RANK_LABEL: Record<RankKey, string> = {
  avgWait: 'avg wait (s)',
  p95Queue: 'P95 queue (veh)',
  avgQueue: 'avg queue (veh)',
};

/** p10–p90 and p25–p75 as floating bars, with the median as a marker. */
export function ModeWaitChart({ modes }: { modes: ApiModeWait[] }) {
  const build = useCallback(
    // Chart.js types a dataset by the chart's own type, so a bar chart holding
    // a scatter dataset for the median marker needs one cast.
    (c: ChartColors): ChartConfiguration =>
      ({
        type: 'bar',
        data: {
          labels: modes.map((m) => m.mode),
          datasets: [
            {
              label: 'p10–p90',
              data: modes.map((m) => [m.p10, m.p90]),
              backgroundColor: modes.map((m) => alpha(MODE_COLORS[m.mode] ?? c.off, 0.22)),
              barPercentage: 0.18,
              grouped: false,
            },
            {
              label: 'p25–p75',
              data: modes.map((m) => [m.p25, m.p75]),
              backgroundColor: modes.map((m) => alpha(MODE_COLORS[m.mode] ?? c.off, 0.85)),
              barPercentage: 0.6,
              grouped: false,
            },
            {
              label: 'median',
              type: 'scatter',
              data: modes.map((m) => ({ x: m.mode, y: m.p50 })),
              pointStyle: 'line',
              pointRadius: 18,
              borderWidth: 3,
              borderColor: c.ink,
              backgroundColor: c.ink,
            },
          ],
        },
        options: {
          indexAxis: 'x',
          plugins: {
            legend: { display: false },
            tooltip: {
              filter: () => true,
              callbacks: {
                label: (item: {
                  dataset: { label?: string };
                  parsed: { y: number | null };
                  raw: unknown;
                }) =>
                  item.dataset.label === 'median'
                    ? ` median ${item.parsed.y} s`
                    : ` ${item.dataset.label}: ${(item.raw as number[])[0]}–${(item.raw as number[])[1]} s`,
              },
            },
          },
          scales: {
            x: { grid: { display: false } },
            y: {
              type: 'logarithmic',
              min: 0.1,
              grid: { color: c.rule2 },
              title: { display: true, text: 'wait, s (log)' },
            },
          },
        },
      }) as unknown as ChartConfiguration,
    [modes]
  );

  return (
    <div className="chartbox h240">
      <ChartCanvas build={build} ariaLabel="Wait distribution by control mode" />
    </div>
  );
}

export function QueueHistogramChart({ bins }: { bins: Array<{ bin: number; count: number }> }) {
  const build = useCallback(
    (c: ChartColors): ChartConfiguration => ({
      type: 'bar',
      data: {
        labels: bins.map((b) => (b.bin >= 60 ? '60+' : `${b.bin}–${b.bin + 4}`)),
        datasets: [
          {
            label: 'samples',
            data: bins.map((b) => b.count),
            backgroundColor: bins.map((b) =>
              b.bin >= 15
                ? alpha(c.pink, 0.85)
                : b.bin >= 10
                  ? alpha(c.amber, 0.85)
                  : alpha(c.mint, 0.85)
            ),
            categoryPercentage: 1,
            barPercentage: 0.94,
          },
        ],
      },
      options: {
        plugins: { legend: { display: false } },
        scales: {
          x: { grid: { display: false }, title: { display: true, text: 'peak queue (vehicles)' } },
          y: {
            grid: { color: c.rule2 },
            ticks: { callback: (v) => (Number(v) >= 1000 ? `${Number(v) / 1000}k` : v) },
          },
        },
      },
    }),
    [bins]
  );

  return (
    <div className="chartbox h240">
      <ChartCanvas build={build} ariaLabel="Peak queue distribution" />
    </div>
  );
}

export function QueueVsWaitChart({
  junctions,
  selectedJunctionId,
}: {
  junctions: ApiJunctionStat[];
  selectedJunctionId: string;
}) {
  const build = useCallback(
    (c: ChartColors): ChartConfiguration => ({
      type: 'bubble',
      data: {
        datasets: [
          {
            label: 'junctions',
            data: junctions.map((j) => ({
              x: j.avgQueue,
              y: j.avgWait,
              r: 4 + Math.sqrt(j.samples) / 12,
              code: j.code,
            })),
            backgroundColor: junctions.map((j) =>
              alpha(j.junctionId === selectedJunctionId ? c.pink : c.blue, 0.55)
            ),
            borderColor: junctions.map((j) =>
              j.junctionId === selectedJunctionId ? c.pink : c.blue
            ),
            borderWidth: 1.5,
          },
        ],
      },
      options: {
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (item) => {
                const raw = item.raw as { code: string; x: number; y: number };
                return ` ${raw.code}: queue ${raw.x.toFixed(1)}, wait ${raw.y.toFixed(1)} s`;
              },
            },
          },
        },
        scales: {
          x: { grid: { color: c.rule2 }, title: { display: true, text: 'avg queue (veh)' } },
          y: { grid: { color: c.rule2 }, title: { display: true, text: 'avg wait (s)' } },
        },
      },
    }),
    [junctions, selectedJunctionId]
  );

  return (
    <div className="chartbox h240">
      <ChartCanvas build={build} ariaLabel="Queue versus wait" />
    </div>
  );
}

export function JunctionRankingChart({
  junctions,
  rankBy,
  selectedJunctionId,
  onFocus,
}: {
  junctions: ApiJunctionStat[];
  rankBy: RankKey;
  selectedJunctionId: string;
  onFocus: (junctionId: string) => void;
}) {
  const rows = [...junctions].sort((a, b) => b[rankBy] - a[rankBy]);

  const build = useCallback(
    (c: ChartColors): ChartConfiguration => ({
      type: 'bar',
      data: {
        labels: rows.map((r) => r.code),
        datasets: [
          {
            label: RANK_LABEL[rankBy],
            data: rows.map((r) => r[rankBy]),
            backgroundColor: rows.map((r, i) =>
              r.junctionId === selectedJunctionId
                ? c.pink
                : i < 3
                  ? alpha(c.amber, 0.9)
                  : alpha(c.blue, 0.75)
            ),
          },
        ],
      },
      options: {
        indexAxis: 'y',
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              title: (items) => {
                const row = rows[items[0].dataIndex];
                return `${row.code} · ${row.name}`;
              },
            },
          },
        },
        onClick: (_event, elements) => {
          const hit = elements[0];
          if (hit) onFocus(rows[hit.index].junctionId);
        },
        scales: {
          y: {
            grid: { display: false },
            ticks: {
              font: { family: "'JetBrains Mono', monospace", size: 10 },
              autoSkip: false,
            },
          },
          x: { grid: { color: c.rule2 }, title: { display: true, text: RANK_LABEL[rankBy] } },
        },
      },
    }),
    [rows, rankBy, selectedJunctionId, onFocus]
  );

  return (
    <div className="chartbox h360">
      <ChartCanvas build={build} ariaLabel="Junction ranking" />
    </div>
  );
}

export function AlertsByHourChart({ alerts }: { alerts: ApiAlertsByHour }) {
  const build = useCallback(
    (c: ChartColors): ChartConfiguration => ({
      type: 'bar',
      data: {
        labels: alerts.hours.map((h) => fmtHour(h)),
        datasets: alerts.rules.map((rule) => ({
          label: rule.rule.replace(/_/g, ' '),
          data: rule.counts,
          backgroundColor: RULE_COLORS[rule.rule] ?? c.off,
          stack: 's',
        })),
      },
      options: {
        plugins: {
          legend: { position: 'bottom' },
          tooltip: {
            callbacks: { label: (item) => ` ${item.dataset.label}: ${num(item.parsed.y ?? 0)}` },
          },
        },
        scales: {
          x: {
            stacked: true,
            grid: { display: false },
            ticks: { maxTicksLimit: 10, maxRotation: 0 },
          },
          y: { stacked: true, grid: { color: c.rule2 } },
        },
      },
    }),
    [alerts]
  );

  return (
    <div className="chartbox h360">
      <ChartCanvas build={build} ariaLabel="Alerts opened per hour" />
    </div>
  );
}
