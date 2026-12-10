/**
 * The queries behind the Analytics page.
 *
 * Security: the filter is four bound parameters and nothing else. The window,
 * bucket size and mode list are chosen from fixed enums by the route, so no
 * request text ever reaches SQL as anything but a parameter. The tables hold
 * simulation measurements and controller events only — no account data.
 *
 * `wait_avg` and `served` are cumulative since the simulator started, so the
 * average wait and the throughput are rebuilt from the windowed columns added
 * in V017. Rows written before that migration have no windowed value, and for
 * those the throughput is derived from the steps between consecutive readings
 * of the same counter — the same rule the approved demo used.
 */
import pool from '../config/db';
import {
  WINDOWED_WAIT,
  filterSql,
  rowsSource,
  steppedRows,
  type SnapshotFilter,
} from './windowedSql';

export type AnalyticsFilter = SnapshotFilter;

export interface TrendPoint {
  t: string;
  avgWait: number;
  avgQueue: number;
  peakQueue: number;
  /** Vehicles per hour in this bucket. */
  throughput: number;
  samples: number;
}

export interface ModeWait {
  mode: string;
  samples: number;
  windowedSamples: number;
  legacySamples: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

export interface JunctionStat {
  junctionId: string;
  code: string;
  name: string;
  avgWait: number;
  avgQueue: number;
  p95Queue: number;
  peakQueue: number;
  samples: number;
}

export interface HeatCell {
  junctionId: string;
  code: string;
  name: string;
  hour: string;
  avgQueue: number;
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export const AnalyticsModel = {
  /** Whether the window still contains rows written before V017. */
  async hasLegacyRows(f: AnalyticsFilter): Promise<boolean> {
    const params: unknown[] = [];
    const result = await pool.query<{ legacy: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM metrics_snapshots
          WHERE ${filterSql(params, f)} AND served_delta IS NULL
       ) AS legacy`,
      params
    );
    return result.rows[0]?.legacy === true;
  },

  /** Headline figures for the KPI strip. */
  async kpis(f: AnalyticsFilter): Promise<{
    avgWait: number;
    avgQueue: number;
    p95Queue: number;
    peakQueue: number;
    served: number;
    samples: number;
    windowedSamples: number;
    legacySamples: number;
    modes: Array<{ mode: string; samples: number }>;
  }> {
    const hasLegacy = await this.hasLegacyRows(f);
    const params: unknown[] = [];
    // The mode counts ride on the same pass as the KPIs: a second scan of the
    // window for four numbers is the most expensive thing this endpoint could
    // do for the least.
    const result = await pool.query<Record<string, unknown>>(
      `WITH rows AS (${steppedRows(params, f, hasLegacy)})
       SELECT ${WINDOWED_WAIT} AS avg_wait,
              COALESCE(AVG(queue_avg), 0) AS avg_queue,
              COALESCE(percentile_cont(0.95) WITHIN GROUP (ORDER BY queue_max), 0) AS p95_queue,
              COALESCE(MAX(queue_max), 0) AS peak_queue,
              COALESCE(SUM(step), 0) AS served,
              COUNT(*)::int AS samples,
              COUNT(*) FILTER (WHERE served_delta IS NOT NULL)::int AS windowed_samples,
              COUNT(*) FILTER (WHERE served_delta IS NULL)::int AS legacy_samples,
              COUNT(*) FILTER (WHERE mode = 'actuated')::int AS mode_actuated,
              COUNT(*) FILTER (WHERE mode = 'ai')::int AS mode_ai,
              COUNT(*) FILTER (WHERE mode = 'fixed')::int AS mode_fixed,
              COUNT(*) FILTER (WHERE mode = 'manual')::int AS mode_manual
         FROM rows`,
      params
    );
    const row = result.rows[0] ?? {};

    const modes = (['actuated', 'ai', 'fixed', 'manual'] as const)
      .map((mode) => ({ mode, samples: num(row[`mode_${mode}`]) }))
      .filter((entry) => entry.samples > 0)
      .sort((a, b) => b.samples - a.samples || a.mode.localeCompare(b.mode));

    return {
      avgWait: num(row.avg_wait),
      avgQueue: num(row.avg_queue),
      p95Queue: num(row.p95_queue),
      peakQueue: num(row.peak_queue),
      served: num(row.served),
      samples: num(row.samples),
      windowedSamples: num(row.windowed_samples),
      legacySamples: num(row.legacy_samples),
      modes,
    };
  },

  /** Time-bucketed series for every metric the trend chart can show. */
  async trend(f: AnalyticsFilter, bucketMinutes: number): Promise<TrendPoint[]> {
    const hasLegacy = await this.hasLegacyRows(f);
    const params: unknown[] = [];
    const bucketSeconds = bucketMinutes * 60;
    const result = await pool.query<Record<string, unknown>>(
      `WITH rows AS (${steppedRows(params, f, hasLegacy)})
       SELECT to_timestamp(FLOOR(EXTRACT(EPOCH FROM recorded_at) / ${bucketSeconds}) * ${bucketSeconds})
                AS bucket,
              ${WINDOWED_WAIT} AS avg_wait,
              COALESCE(AVG(queue_avg), 0) AS avg_queue,
              COALESCE(MAX(queue_max), 0) AS peak_queue,
              COALESCE(SUM(step), 0) AS served,
              COUNT(*)::int AS samples
         FROM rows
        GROUP BY bucket
        ORDER BY bucket ASC`,
      params
    );
    return result.rows.map((row) => ({
      t: (row.bucket as Date).toISOString(),
      avgWait: num(row.avg_wait),
      avgQueue: num(row.avg_queue),
      peakQueue: num(row.peak_queue),
      throughput: (num(row.served) * 60) / bucketMinutes,
      samples: num(row.samples),
    }));
  },

  /** Average queue per junction per hour, for the congestion heatmap. */
  async heatmap(f: AnalyticsFilter): Promise<{ hours: string[]; cells: HeatCell[] }> {
    const params: unknown[] = [];
    // Aggregated before the junction names are joined: grouping by the id
    // alone keeps the aggregate in memory, where grouping by the name columns
    // too makes the planner sort 400k rows on disk.
    const result = await pool.query<Record<string, unknown>>(
      `WITH cells AS (
         SELECT junction_id, date_trunc('hour', recorded_at) AS hour, AVG(queue_avg) AS avg_queue
           FROM metrics_snapshots
          WHERE ${filterSql(params, f)}
          GROUP BY junction_id, hour
       )
       SELECT c.junction_id, j.code, j.name, c.hour, c.avg_queue
         FROM cells c
         JOIN junction_def j ON j.id = c.junction_id
        ORDER BY j.code ASC, c.hour ASC`,
      params
    );
    const cells = result.rows.map((row) => ({
      junctionId: String(row.junction_id),
      code: String(row.code),
      name: String(row.name),
      hour: (row.hour as Date).toISOString(),
      avgQueue: num(row.avg_queue),
    }));
    const hours = [...new Set(cells.map((c) => c.hour))].sort();
    return { hours, cells };
  },

  /** Wait percentiles per control mode, and the peak-queue histogram. */
  async distributions(f: AnalyticsFilter): Promise<{
    modeWait: ModeWait[];
    queueHistogram: Array<{ bin: number; count: number }>;
  }> {
    const params: unknown[] = [];
    const modeRows = await pool.query<Record<string, unknown>>(
      `WITH rows AS (${rowsSource(params, f)})
       SELECT mode,
              COUNT(*)::int AS samples,
              COUNT(*) FILTER (WHERE served_delta IS NOT NULL)::int AS windowed_samples,
              COUNT(*) FILTER (WHERE served_delta IS NULL)::int AS legacy_samples,
              COALESCE(percentile_cont(0.10) WITHIN GROUP (ORDER BY wait), 0) AS p10,
              COALESCE(percentile_cont(0.25) WITHIN GROUP (ORDER BY wait), 0) AS p25,
              COALESCE(percentile_cont(0.50) WITHIN GROUP (ORDER BY wait), 0) AS p50,
              COALESCE(percentile_cont(0.75) WITHIN GROUP (ORDER BY wait), 0) AS p75,
              COALESCE(percentile_cont(0.90) WITHIN GROUP (ORDER BY wait), 0) AS p90
         FROM (SELECT mode, served_delta, COALESCE(wait_interval, wait_avg) AS wait FROM rows) w
        GROUP BY mode
        ORDER BY mode ASC`,
      params
    );

    const histParams: unknown[] = [];
    const histRows = await pool.query<{ bin: string; n: string }>(
      `SELECT (queue_max / 5) * 5 AS bin, COUNT(*)::int AS n
         FROM metrics_snapshots
        WHERE ${filterSql(histParams, f)}
        GROUP BY bin
        ORDER BY bin ASC`,
      histParams
    );

    return {
      modeWait: modeRows.rows.map((row) => ({
        mode: String(row.mode),
        samples: num(row.samples),
        windowedSamples: num(row.windowed_samples),
        legacySamples: num(row.legacy_samples),
        p10: num(row.p10),
        p25: num(row.p25),
        p50: num(row.p50),
        p75: num(row.p75),
        p90: num(row.p90),
      })),
      queueHistogram: histRows.rows.map((row) => ({ bin: num(row.bin), count: num(row.n) })),
    };
  },

  /** Per-junction figures for the ranking, the bubble chart and the insights. */
  async junctions(f: AnalyticsFilter): Promise<JunctionStat[]> {
    const params: unknown[] = [];
    const result = await pool.query<Record<string, unknown>>(
      `WITH rows AS (${rowsSource(params, f)}),
            per AS (
         SELECT junction_id,
                ${WINDOWED_WAIT} AS avg_wait,
                COALESCE(AVG(queue_avg), 0) AS avg_queue,
                COALESCE(percentile_cont(0.95) WITHIN GROUP (ORDER BY queue_max), 0) AS p95_queue,
                COALESCE(MAX(queue_max), 0) AS peak_queue,
                COUNT(*)::int AS samples
           FROM rows
          GROUP BY junction_id
       )
       SELECT p.junction_id, j.code, j.name, p.avg_wait, p.avg_queue, p.p95_queue,
              p.peak_queue, p.samples
         FROM per p
         JOIN junction_def j ON j.id = p.junction_id
        ORDER BY j.code ASC`,
      params
    );
    return result.rows.map((row) => ({
      junctionId: String(row.junction_id),
      code: String(row.code),
      name: String(row.name),
      avgWait: num(row.avg_wait),
      avgQueue: num(row.avg_queue),
      p95Queue: num(row.p95_queue),
      peakQueue: num(row.peak_queue),
      samples: num(row.samples),
    }));
  },

  /** Alerts opened per hour, split by rule. */
  async alertsByHour(f: AnalyticsFilter): Promise<{
    hours: string[];
    rules: Array<{ rule: string; counts: number[] }>;
    total: number;
  }> {
    const params: unknown[] = [f.from, f.to];
    const clauses = ['opened_at >= $1', 'opened_at <= $2'];
    if (f.junctionId) clauses.push(`junction_id = $${params.push(f.junctionId)}`);

    const result = await pool.query<{ hour: Date; rule: string; n: string }>(
      `SELECT date_trunc('hour', opened_at) AS hour, rule, COUNT(*)::int AS n
         FROM alerts
        WHERE ${clauses.join(' AND ')}
        GROUP BY hour, rule
        ORDER BY hour ASC, rule ASC`,
      params
    );

    const hours = [...new Set(result.rows.map((r) => r.hour.toISOString()))].sort();
    const byRule = new Map<string, number[]>();
    for (const row of result.rows) {
      const index = hours.indexOf(row.hour.toISOString());
      if (!byRule.has(row.rule)) byRule.set(row.rule, new Array(hours.length).fill(0));
      byRule.get(row.rule)![index] = num(row.n);
    }
    const rules = [...byRule.entries()].map(([rule, counts]) => ({ rule, counts }));
    return { hours, rules, total: result.rows.reduce((sum, r) => sum + num(r.n), 0) };
  },
};
