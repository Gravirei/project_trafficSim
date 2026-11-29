/**
 * metrics.model — time-series measurements used by the analytics and history
 * routes.
 *
 * Security notes:
 *  - Every value that can be influenced by a request is passed as a bound
 *    parameter ($1, $2, ...). No user text is ever concatenated into SQL,
 *    including ORDER BY (which is a fixed literal).
 *  - The table contains simulation measurements only — no usernames, emails,
 *    password hashes or tokens — so a successful read cannot expose account
 *    data.
 *  - `recorded_at` is always set by the database (NOW()), never from a
 *    client-supplied timestamp.
 */
import pool from '../config/db';
import type { ClientSnapshot } from '../engine/auditRunner';

export interface MetricsRow {
  id: number;
  junction_id: string;
  recorded_at: Date;
  sim_t: number;
  phase: number;
  interval: string;
  queues: number[];
  queue_max: number;
  queue_avg: number;
  wait_avg: number;
  wait_max: number;
  served: number;
  ped_active: boolean;
  preempt_active: boolean;
}

export interface MetricsSummary {
  avgWait: number;
  p95Queue: number;
  peakQueue: number;
  avgQueue: number;
  samples: number;
  served: number;
  pedCalls: number;
  preempts: number;
}

export interface MetricsPoint {
  t: string;
  avgWait: number;
  p95Queue: number;
  peakQueue: number;
  samples: number;
}

export interface JunctionMetric {
  junctionId: string;
  samples: number;
  avgWait: number;
  p95Queue: number;
  peakQueue: number;
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** Convert a DB row to the public shape, coercing int8/bigint strings. */
function toPublicRow(row: Record<string, unknown>): MetricsRow {
  const queues = row.queues;
  return {
    id: num(row.id),
    junction_id: String(row.junction_id),
    recorded_at: row.recorded_at as Date,
    sim_t: num(row.sim_t),
    phase: num(row.phase),
    interval: String(row.interval),
    queues: Array.isArray(queues) ? queues.map(num) : [],
    queue_max: num(row.queue_max),
    queue_avg: num(row.queue_avg),
    wait_avg: num(row.wait_avg),
    wait_max: num(row.wait_max),
    served: num(row.served),
    ped_active: row.ped_active === true,
    preempt_active: row.preempt_active === true,
  };
}

export const MetricsModel = {
  /** Store one desk snapshot. Called only after auth + zod validation. */
  async insertSnapshot(snap: ClientSnapshot): Promise<void> {
    const queues = snap.queues;
    const queueMax = queues.length > 0 ? Math.max(...queues) : 0;
    const queueAvg =
      queues.length > 0 ? queues.reduce((sum, q) => sum + q, 0) / queues.length : 0;

    await pool.query(
      `INSERT INTO metrics_snapshots
         (junction_id, sim_t, phase, "interval", queues, queue_max, queue_avg,
          wait_avg, wait_max, served, ped_active, preempt_active)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11, $12)`,
      [
        snap.junctionId,
        snap.simT,
        snap.phase,
        snap.interval,
        JSON.stringify(queues),
        queueMax,
        queueAvg,
        snap.waitAvg,
        snap.waitMax,
        snap.served,
        snap.pedActive === true || snap.pedPending === true,
        snap.preempt !== null && snap.preempt !== undefined,
      ],
    );
  },

  /** Aggregate KPIs for a fixed time window. `minutes` is a validated number. */
  async summary(opts: {
    minutes: number;
    junctionId: string | null;
  }): Promise<MetricsSummary> {
    const result = await pool.query<Record<string, unknown>>(
      `SELECT
         COALESCE(AVG(wait_avg), 0) AS avg_wait,
         COALESCE(percentile_cont(0.95) WITHIN GROUP (ORDER BY queue_max), 0) AS p95_queue,
         COALESCE(MAX(queue_max), 0) AS peak_queue,
         COALESCE(AVG(queue_avg), 0) AS avg_queue,
         COUNT(*)::int AS samples,
         COALESCE(SUM(served), 0)::bigint AS served
       FROM metrics_snapshots
       WHERE recorded_at >= NOW() - make_interval(mins => $1)
         AND ($2::text IS NULL OR junction_id = $2)`,
      [opts.minutes, opts.junctionId],
    );
    const row = result.rows[0] ?? {};

    const counts = await pool.query<Record<string, unknown>>(
      `SELECT
         COUNT(*) FILTER (WHERE tag = 'ped')::int AS ped_calls,
         COUNT(*) FILTER (WHERE tag = 'sys' AND msg LIKE $3)::int AS preempts
       FROM event_log
       WHERE recorded_at >= NOW() - make_interval(mins => $1)
         AND ($2::text IS NULL OR junction_id = $2)`,
      [opts.minutes, opts.junctionId, 'PREEMPT:%'],
    );
    const c = counts.rows[0] ?? {};

    return {
      avgWait: num(row.avg_wait),
      p95Queue: num(row.p95_queue),
      peakQueue: num(row.peak_queue),
      avgQueue: num(row.avg_queue),
      samples: num(row.samples),
      served: num(row.served),
      pedCalls: num(c.ped_calls),
      preempts: num(c.preempts),
    };
  },

  /** Time-bucketed trend points. `bucketSeconds` is a validated integer. */
  async series(opts: {
    minutes: number;
    bucketSeconds: number;
    junctionId: string | null;
  }): Promise<MetricsPoint[]> {
    const result = await pool.query<Record<string, unknown>>(
      `SELECT to_timestamp(FLOOR(EXTRACT(EPOCH FROM recorded_at) / $2) * $2) AS bucket,
              COALESCE(AVG(wait_avg), 0) AS avg_wait,
              COALESCE(percentile_cont(0.95) WITHIN GROUP (ORDER BY queue_max), 0) AS p95_queue,
              COALESCE(MAX(queue_max), 0) AS peak_queue,
              COUNT(*)::int AS samples
         FROM metrics_snapshots
        WHERE recorded_at >= NOW() - make_interval(mins => $1)
          AND ($3::text IS NULL OR junction_id = $3)
        GROUP BY bucket
        ORDER BY bucket ASC`,
      [opts.minutes, opts.bucketSeconds, opts.junctionId],
    );
    return result.rows.map((row) => ({
      t: (row.bucket as Date).toISOString(),
      avgWait: num(row.avg_wait),
      p95Queue: num(row.p95_queue),
      peakQueue: num(row.peak_queue),
      samples: num(row.samples),
    }));
  },

  /** Per-junction breakdown so operators can spot the worst sites. */
  async byJunction(minutes: number): Promise<JunctionMetric[]> {
    const result = await pool.query<Record<string, unknown>>(
      `SELECT junction_id,
              COUNT(*)::int AS samples,
              COALESCE(AVG(wait_avg), 0) AS avg_wait,
              COALESCE(percentile_cont(0.95) WITHIN GROUP (ORDER BY queue_max), 0) AS p95_queue,
              COALESCE(MAX(queue_max), 0) AS peak_queue
         FROM metrics_snapshots
        WHERE recorded_at >= NOW() - make_interval(mins => $1)
        GROUP BY junction_id
        ORDER BY p95_queue DESC, junction_id ASC`,
      [minutes],
    );
    return result.rows.map((row) => ({
      junctionId: String(row.junction_id),
      samples: num(row.samples),
      avgWait: num(row.avg_wait),
      p95Queue: num(row.p95_queue),
      peakQueue: num(row.peak_queue),
    }));
  },

  /**
   * Raw rows for the history screen. Fetches limit + 1 so the caller can
   * report `hasMore` without an extra COUNT query. From/to are Date objects
   * produced by the route after range validation.
   */
  async list(opts: {
    junctionId: string | null;
    from: Date;
    to: Date;
    limit: number;
    offset: number;
  }): Promise<MetricsRow[]> {
    const result = await pool.query<Record<string, unknown>>(
      `SELECT id, junction_id, recorded_at, sim_t, phase, "interval", queues,
              queue_max, queue_avg, wait_avg, wait_max, served,
              ped_active, preempt_active
         FROM metrics_snapshots
        WHERE ($1::text IS NULL OR junction_id = $1)
          AND recorded_at >= $2
          AND recorded_at <= $3
        ORDER BY recorded_at DESC, id DESC
        LIMIT $4 OFFSET $5`,
      [opts.junctionId, opts.from, opts.to, opts.limit + 1, opts.offset],
    );
    return result.rows.map(toPublicRow);
  },

  /** Retention cleanup; called by the server's hourly janitor. */
  async purgeOlderThan(hours: number): Promise<number> {
    const result = await pool.query(
      `DELETE FROM metrics_snapshots
        WHERE recorded_at < NOW() - make_interval(hours => $1)`,
      [hours],
    );
    return result.rowCount ?? 0;
  },
};
