/**
 * The two queries behind the History page that the raw-snapshot list does not
 * already answer: the 24-hour overview the inspected window is shaded on, and
 * the merged event stream.
 *
 * Security: every value is a bound parameter, and the junction id and time
 * range are validated by the route before they get here.
 */
import pool from '../config/db';
import { WINDOWED_WAIT, rowsSource, type SnapshotFilter } from './windowedSql';
import type { LogTag } from '../engine/sim/types';

export interface OverviewPoint {
  t: string;
  avgQueue: number;
  avgWait: number;
  samples: number;
}

export type EventSeverity = 'critical' | 'warning' | 'info';

export interface HistoryEvent {
  kind: 'alert' | 'event';
  id: string;
  at: string;
  severity: EventSeverity;
  title: string;
  detail: string | null;
  /** Alerts only. */
  rule: string | null;
  /** Alerts only: the message key the console renders the title with. */
  title_key?: string | null;
  /** Alerts only: the message key the console renders the detail with. */
  detail_key?: string | null;
  /** Alerts only: the parameters those keys are rendered with. */
  params?: Record<string, string | number> | null;
  state: string | null;
  resolvedAt: string | null;
  /** Controller events only. */
  tag: LogTag | null;
}

/**
 * A controller event has no severity of its own, so it is given one the
 * Critical and Warnings chips can show. Preemption is the only event an
 * operator would call critical; the rest are changes to how the junction is
 * being driven.
 */
const TAG_SEVERITY: Record<LogTag, EventSeverity> = {
  ev: 'critical',
  mode: 'warning',
  sys: 'warning',
  ped: 'warning',
  phase: 'info',
};

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export const HistoryModel = {
  /** Time-bucketed queue and wait for one junction, for the overview chart. */
  async overview(opts: {
    junctionId: string;
    from: Date;
    to: Date;
    bucketSeconds: number;
  }): Promise<OverviewPoint[]> {
    const f: SnapshotFilter = {
      from: opts.from,
      to: opts.to,
      junctionId: opts.junctionId,
      modes: null,
    };
    const params: unknown[] = [];
    const source = rowsSource(params, f);
    const bucket = `$${params.push(opts.bucketSeconds)}`;
    const result = await pool.query<Record<string, unknown>>(
      `WITH rows AS (${source})
       SELECT to_timestamp(FLOOR(EXTRACT(EPOCH FROM recorded_at) / ${bucket}) * ${bucket}) AS bucket,
              COALESCE(AVG(queue_avg), 0) AS avg_queue,
              ${WINDOWED_WAIT} AS avg_wait,
              COUNT(*)::int AS samples
         FROM rows
        GROUP BY bucket
        ORDER BY bucket ASC`,
      params
    );
    return result.rows.map((row) => ({
      t: (row.bucket as Date).toISOString(),
      avgQueue: num(row.avg_queue),
      avgWait: num(row.avg_wait),
      samples: num(row.samples),
    }));
  },

  /** Alerts and controller events for a junction, merged and newest first. */
  async events(opts: {
    junctionId: string | null;
    from: Date;
    to: Date;
    limit: number;
  }): Promise<HistoryEvent[]> {
    const alerts = await pool.query<Record<string, unknown>>(
      `SELECT id, rule, severity, title, detail, title_key, detail_key, params, state, opened_at, resolved_at
         FROM alerts
        WHERE ($1::text IS NULL OR junction_id = $1)
          AND opened_at >= $2
          AND opened_at <= $3
        ORDER BY opened_at DESC
        LIMIT $4`,
      [opts.junctionId, opts.from, opts.to, opts.limit]
    );

    const events = await pool.query<Record<string, unknown>>(
      `SELECT id, tag, msg, recorded_at
         FROM event_log
        WHERE ($1::text IS NULL OR junction_id = $1)
          AND recorded_at >= $2
          AND recorded_at <= $3
          AND tag <> 'phase'
        ORDER BY recorded_at DESC
        LIMIT $4`,
      [opts.junctionId, opts.from, opts.to, opts.limit]
    );

    const merged: HistoryEvent[] = [
      ...alerts.rows.map((row) => ({
        kind: 'alert' as const,
        id: String(row.id),
        at: (row.opened_at as Date).toISOString(),
        severity: String(row.severity) as EventSeverity,
        title: String(row.title),
        detail: row.detail === null || row.detail === undefined ? null : String(row.detail),
        rule: String(row.rule),
        title_key: (row.title_key as string | null) ?? null,
        detail_key: (row.detail_key as string | null) ?? null,
        params: (row.params as Record<string, string | number> | null) ?? null,
        state: String(row.state),
        resolvedAt: row.resolved_at ? (row.resolved_at as Date).toISOString() : null,
        tag: null,
      })),
      ...events.rows.map((row) => {
        const tag = String(row.tag) as LogTag;
        return {
          kind: 'event' as const,
          id: String(row.id),
          at: (row.recorded_at as Date).toISOString(),
          severity: TAG_SEVERITY[tag] ?? 'info',
          title: String(row.msg),
          detail: null,
          rule: null,
          state: null,
          resolvedAt: null,
          tag,
        };
      }),
    ];

    merged.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    return merged.slice(0, opts.limit);
  },
};
