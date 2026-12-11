'use client';

import { useCallback } from 'react';
import type { ChartConfiguration } from 'chart.js';
import { useFormatter, useTranslations } from 'next-intl';
import { ChartCanvas } from '@/components/charts/ChartCanvas';
import { MODE_COLORS, RULE_COLORS, alpha, type ChartColors } from '@/components/charts/theme';
import { NETWORK_TIME_ZONE } from '@/lib/format';
import type { ApiAlertsByHour, ApiJunctionStat, ApiModeWait } from '@/lib/api/types';

export type RankKey = 'avgWait' | 'p95Queue' | 'avgQueue';

const RANK_KEY: Record<RankKey, string> = {
  avgWait: 'charts.rankAxis.avgWait',
  p95Queue: 'charts.rankAxis.p95Queue',
  avgQueue: 'charts.rankAxis.avgQueue',
};

const MODE_KEY: Record<string, string> = {
  actuated: 'modeNames.actuated',
  ai: 'modeNames.ai',
  fixed: 'modeNames.fixed',
  manual: 'modeNames.manual',
};

/** Every instant is drawn in the network's local time, so a chart and the
 * console clock agree whichever locale the console is in. */
const CLOCK = {
  timeZone: NETWORK_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
} as const;

const ONE_DP = { minimumFractionDigits: 1, maximumFractionDigits: 1 } as const;
const AT_MOST_ONE_DP = { maximumFractionDigits: 1 } as const;

/** p10–p90 and p25–p75 as floating bars, with the median as a marker. */
export function ModeWaitChart({ modes }: { modes: ApiModeWait[] }) {
  const t = useTranslations('analytics');
  const format = useFormatter();
  const modeName = useCallback((mode: string) => (MODE_KEY[mode] ? t(MODE_KEY[mode]) : mode), [t]);

  const build = useCallback(
    // Chart.js types a dataset by the chart's own type, so a bar chart holding
    // a scatter dataset for the median marker needs one cast.
    (c: ChartColors): ChartConfiguration =>
      ({
        type: 'bar',
        data: {
          labels: modes.map((m) => modeName(m.mode)),
          datasets: [
            {
              label: t('charts.p10p90'),
              data: modes.map((m) => [m.p10, m.p90]),
              backgroundColor: modes.map((m) => alpha(MODE_COLORS[m.mode] ?? c.off, 0.22)),
              barPercentage: 0.18,
              grouped: false,
            },
            {
              label: t('charts.p25p75'),
              data: modes.map((m) => [m.p25, m.p75]),
              backgroundColor: modes.map((m) => alpha(MODE_COLORS[m.mode] ?? c.off, 0.85)),
              barPercentage: 0.6,
              grouped: false,
            },
            {
              label: t('charts.median'),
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
                  datasetIndex: number;
                  dataset: { label?: string };
                  parsed: { y: number | null };
                  raw: unknown;
                }) =>
                  item.datasetIndex === 2
                    ? t('charts.medianTooltip', {
                        value: format.number(item.parsed.y ?? 0, AT_MOST_ONE_DP),
                        unit: t('units.s'),
                      })
                    : t('charts.rangeTooltip', {
                        label: item.dataset.label ?? '',
                        from: format.number((item.raw as number[])[0], AT_MOST_ONE_DP),
                        to: format.number((item.raw as number[])[1], AT_MOST_ONE_DP),
                        unit: t('units.s'),
                      }),
              },
            },
          },
          scales: {
            x: { grid: { display: false } },
            y: {
              type: 'logarithmic',
              min: 0.1,
              grid: { color: c.rule2 },
              title: { display: true, text: t('charts.waitLogAxis') },
            },
          },
        },
      }) as unknown as ChartConfiguration,
    [modes, modeName, format, t]
  );

  return (
    <div className="chartbox h240">
      <ChartCanvas build={build} ariaLabel={t('charts.modeWaitAria')} />
    </div>
  );
}

export function QueueHistogramChart({ bins }: { bins: Array<{ bin: number; count: number }> }) {
  const t = useTranslations('analytics');
  const format = useFormatter();

  const build = useCallback(
    (c: ChartColors): ChartConfiguration => ({
      type: 'bar',
      data: {
        labels: bins.map((b) =>
          b.bin >= 60
            ? t('charts.binOpen', { from: format.number(b.bin) })
            : t('charts.bin', { from: format.number(b.bin), to: format.number(b.bin + 4) })
        ),
        datasets: [
          {
            label: t('charts.samples'),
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
          x: {
            grid: { display: false },
            title: { display: true, text: t('charts.peakQueueAxis') },
          },
          y: {
            grid: { color: c.rule2 },
            ticks: { callback: (v) => format.number(Number(v)) },
          },
        },
      },
    }),
    [bins, format, t]
  );

  return (
    <div className="chartbox h240">
      <ChartCanvas build={build} ariaLabel={t('charts.peakQueueAria')} />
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
  const t = useTranslations('analytics');
  const format = useFormatter();

  const build = useCallback(
    (c: ChartColors): ChartConfiguration => ({
      type: 'bubble',
      data: {
        datasets: [
          {
            label: t('charts.junctions'),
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
                return t('charts.bubbleTooltip', {
                  code: raw.code,
                  queue: format.number(raw.x, ONE_DP),
                  wait: format.number(raw.y, ONE_DP),
                  unit: t('units.s'),
                });
              },
            },
          },
        },
        scales: {
          x: { grid: { color: c.rule2 }, title: { display: true, text: t('charts.avgQueueAxis') } },
          y: { grid: { color: c.rule2 }, title: { display: true, text: t('charts.avgWaitAxis') } },
        },
      },
    }),
    [junctions, selectedJunctionId, format, t]
  );

  return (
    <div className="chartbox h240">
      <ChartCanvas build={build} ariaLabel={t('charts.queueVsWaitAria')} />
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
  const t = useTranslations('analytics');
  const rows = [...junctions].sort((a, b) => b[rankBy] - a[rankBy]);
  const rankLabel = t(RANK_KEY[rankBy]);

  const build = useCallback(
    (c: ChartColors): ChartConfiguration => ({
      type: 'bar',
      data: {
        labels: rows.map((r) => r.code),
        datasets: [
          {
            label: rankLabel,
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
          x: { grid: { color: c.rule2 }, title: { display: true, text: rankLabel } },
        },
      },
    }),
    [rows, rankBy, rankLabel, selectedJunctionId, onFocus]
  );

  return (
    <div className="chartbox h360">
      <ChartCanvas build={build} ariaLabel={t('charts.rankingAria')} />
    </div>
  );
}

export function AlertsByHourChart({ alerts }: { alerts: ApiAlertsByHour }) {
  const t = useTranslations('analytics');
  const format = useFormatter();

  const build = useCallback(
    (c: ChartColors): ChartConfiguration => ({
      type: 'bar',
      data: {
        labels: alerts.hours.map((h) => format.dateTime(new Date(h), CLOCK)),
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
            callbacks: {
              label: (item) =>
                t('charts.ruleTooltip', {
                  rule: item.dataset.label ?? '',
                  count: format.number(item.parsed.y ?? 0),
                }),
            },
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
    [alerts, format, t]
  );

  return (
    <div className="chartbox h360">
      <ChartCanvas build={build} ariaLabel={t('charts.alertsAria')} />
    </div>
  );
}
