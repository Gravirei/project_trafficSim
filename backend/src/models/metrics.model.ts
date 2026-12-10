/**
 * Time-series measurements for the analytics and history routes.
 * Security: request-influenced values are bound parameters ($1, $2, ...);
 * no user text is concatenated into SQL, including ORDER BY (fixed literal).
 * The table holds simulation data only — no usernames, emails, password hashes
 * or tokens. `recorded_at` is set by the DB (NOW()), never by a client.
 */
import pool from '../config/db';

export interface MetricsRow {
  id: number;
  junction_id: string;
  mode: string;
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
  served_delta: number | null;
  wait_interval: number | null;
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

/** null-preserving counterpart of `num`, for the nullable windowed columns. */
function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Convert a DB row to the public shape, coercing int8/bigint strings. */
function toPublicRow(row: Record<string, unknown>): MetricsRow {
  const queues = row.queues;
  return {
    id: num(row.id),
    junction_id: String(row.junction_id),
    mode: String(row.mode ?? ''),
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
    served_delta: numOrNull(row.served_delta),
    wait_interval: numOrNull(row.wait_interval),
    ped_active: row.ped_active === true,
    preempt_active: row.preempt_active === true,
  };
}

/** What the simulation server records for one junction at one instant. */
export interface MetricsSnapshot {
  junctionId: string;
  mode: string;
  simT: number;
  phase: number;
  interval: string;
  queues: number[];
  waitAvg: number;
  waitMax: number;
  served: number;
  /** Vehicles served since the previous snapshot; null when unknown. */
  servedDelta: number | null;
  /** Mean wait of those vehicles; null when unknown or none served. */
  waitInterval: number | null;
  pedActive: boolean;
  preemptActive: boolean;
}

export const MetricsModel = {
  /** Store one simulation snapshot. Written by the server, never by a client. */
  async insertSnapshot(snap: MetricsSnapshot): Promise<void> {
    const queues = snap.queues;
    const queueMax = queues.length > 0 ? Math.max(...queues) : 0;
    const queueAvg = queues.length > 0 ? queues.reduce((sum, q) => sum + q, 0) / queues.length : 0;

    await pool.query(
      `INSERT INTO metrics_snapshots
         (junction_id, mode, sim_t, phase, "interval", queues, queue_max, queue_avg,
          wait_avg, wait_max, served, served_delta, wait_interval, ped_active, preempt_active)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [
        snap.junctionId,
        snap.mode,
        snap.simT,
        snap.phase,
        snap.interval,
        JSON.stringify(queues),
        queueMax,
        queueAvg,
        snap.waitAvg,
        snap.waitMax,
        snap.served,
        snap.servedDelta,
        snap.waitInterval,
        snap.pedActive,
        snap.preemptActive,
      ]
    );
  },

  /** Aggregate KPIs for a fixed time window. `minutes` is a validated number. */
  async summary(opts: { minutes: number; junctionId: string | null }): Promise<MetricsSummary> {
    const result = await pool.query<Record<string, unknown>>(
      `SELECT
         COALESCE(AVG(wait_avg), 0) AS avg_wait,
         COALESCE(percentile_cont(0.95) WITHIN GROUP (ORDER BY queue_max), 0) AS p95_queue,
         COALESCE(MAX(queue_max), 0) AS peak_queue,
         COALESCE(AVG(queue_avg), 0) AS avg_queue,
         COUNT(*)::int AS samples,
         COALESCE((
           SELECT SUM(delta) FROM (
             SELECT MAX(served) - MIN(served) AS delta
               FROM metrics_snapshots
              WHERE recorded_at >= NOW() - make_interval(mins => $1)
                AND ($2::text IS NULL OR junction_id = $2)
              GROUP BY junction_id
           ) d
         ), 0)::bigint AS served
       FROM metrics_snapshots
       WHERE recorded_at >= NOW() - make_interval(mins => $1)
         AND ($2::text IS NULL OR junction_id = $2)`,
      [opts.minutes, opts.junctionId]
    );
    const row = result.rows[0] ?? {};

    const counts = await pool.query<Record<string, unknown>>(
      `SELECT
         COUNT(*) FILTER (WHERE tag = 'ped')::int AS ped_calls,
         COUNT(*) FILTER (WHERE tag = 'sys' AND msg LIKE $3)::int AS preempts
       FROM event_log
       WHERE recorded_at >= NOW() - make_interval(mins => $1)
         AND ($2::text IS NULL OR junction_id = $2)`,
      [opts.minutes, opts.junctionId, 'PREEMPT:%']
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
      [opts.minutes, opts.bucketSeconds, opts.junctionId]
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
      [minutes]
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
      `SELECT id, junction_id, mode, recorded_at, sim_t, phase, "interval", queues,
              queue_max, queue_avg, wait_avg, wait_max, served,
              served_delta, wait_interval, ped_active, preempt_active
         FROM metrics_snapshots
        WHERE ($1::text IS NULL OR junction_id = $1)
          AND recorded_at >= $2
          AND recorded_at <= $3
        ORDER BY recorded_at DESC, id DESC
        LIMIT $4 OFFSET $5`,
      [opts.junctionId, opts.from, opts.to, opts.limit + 1, opts.offset]
    );
    return result.rows.map(toPublicRow);
  },

  /** Retention cleanup; called by the server's hourly janitor. */
  /**
   * Performance grouped by the control mode that produced it. This is what
   * answers "did adaptive actually help", using real history rather than an
   * experiment.
   */
  async byMode(opts: { minutes: number; junctionId: string | null }): Promise<
    Array<{
      mode: string;
      samples: number;
      avg_wait: number;
      p95_queue: number;
      peak_queue: number;
      served: number;
      firstSeen: string;
      lastSeen: string;
    }>
  > {
    // `served` is cumulative per junction, so vehicles served in the window is
    // the per-junction delta, computed once per (junction, mode).
    const params: unknown[] = [opts.minutes];
    const where = ["recorded_at >= NOW() - ($1 || ' minutes')::interval"];
    if (opts.junctionId) {
      params.push(opts.junctionId);
      where.push(`junction_id = $${params.length}`);
    }
    const filter = where.join(' AND ');

    const result = await pool.query(
      `WITH deltas AS (
         SELECT junction_id, mode, MAX(served) - MIN(served) AS delta
           FROM metrics_snapshots
          WHERE ${filter}
          GROUP BY junction_id, mode
       )
       SELECT m.mode,
              COUNT(*)::int                                            AS samples,
              COALESCE(AVG(m.wait_avg), 0)::numeric(10,3)               AS avg_wait,
              COALESCE(percentile_cont(0.95) WITHIN GROUP
                (ORDER BY m.queue_max), 0)::numeric(10,3)               AS p95_queue,
              COALESCE(MAX(m.queue_max), 0)::int                        AS peak_queue,
              COALESCE((SELECT SUM(delta) FROM deltas d
                         WHERE d.mode = m.mode), 0)::int               AS served,
              MIN(m.recorded_at)                                       AS first_seen,
              MAX(m.recorded_at)                                       AS last_seen
         FROM metrics_snapshots m
        WHERE ${filter}
        GROUP BY m.mode
        ORDER BY samples DESC`,
      params
    );
    return result.rows.map((r) => ({
      mode: r.mode,
      samples: r.samples,
      avg_wait: Number(r.avg_wait),
      p95_queue: Number(r.p95_queue),
      peak_queue: r.peak_queue,
      served: r.served,
      firstSeen: r.first_seen,
      lastSeen: r.last_seen,
    }));
  },

  /** Demand offered against vehicles actually served, per junction. */
  async demandVsThroughput(
    minutes: number
  ): Promise<Array<{ junction_id: string; served: number; avg_queue: number; samples: number }>> {
    const result = await pool.query(
      `SELECT junction_id,
              COALESCE(MAX(served) - MIN(served), 0)::int AS served,
              COALESCE(AVG(queue_avg), 0)::numeric(10,3) AS avg_queue,
              COUNT(*)::int                              AS samples
         FROM metrics_snapshots
        WHERE recorded_at >= NOW() - ($1 || ' minutes')::interval
        GROUP BY junction_id
        ORDER BY served DESC`,
      [minutes]
    );
    return result.rows.map((r) => ({
      junction_id: r.junction_id,
      served: r.served,
      avg_queue: Number(r.avg_queue),
      samples: r.samples,
    }));
  },

  async purgeOlderThan(hours: number): Promise<number> {
    const result = await pool.query(
      `DELETE FROM metrics_snapshots
        WHERE recorded_at < NOW() - make_interval(hours => $1)`,
      [hours]
    );
    return result.rowCount ?? 0;
  },
};
