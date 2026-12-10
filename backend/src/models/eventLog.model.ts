/**
 * `event_log` — the persisted controller events behind the History event
 * stream and the Analytics chart annotations.
 *
 * Security: every value is a bound parameter; no client text reaches SQL as
 * anything but a parameter. The table holds simulation events only.
 */
import pool from '../config/db';
import type { EventRow } from '../engine/eventWriter';
import type { LogTag } from '../engine/sim/types';

export interface EventLogRow {
  id: string;
  junction_id: string;
  t: number;
  tag: LogTag;
  msg: string;
  recorded_at: string;
}

export const EventLogModel = {
  /** One statement per batch, however many rows the batch holds. */
  async insertMany(rows: EventRow[]): Promise<number> {
    if (rows.length === 0) return 0;

    const values: unknown[] = [];
    const tuples = rows.map((row, i) => {
      const base = i * 4;
      values.push(row.junctionId, Math.round(row.simT * 100) / 100, row.tag, row.msg);
      return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4})`;
    });

    const result = await pool.query(
      `INSERT INTO event_log (junction_id, t, tag, msg) VALUES ${tuples.join(', ')}`,
      values
    );
    return result.rowCount ?? 0;
  },

  async list(opts: {
    junctionId: string | null;
    from: Date;
    to: Date;
    limit: number;
  }): Promise<EventLogRow[]> {
    const result = await pool.query<EventLogRow>(
      `SELECT id, junction_id, t, tag, msg, recorded_at
         FROM event_log
        WHERE ($1::text IS NULL OR junction_id = $1)
          AND recorded_at >= $2
          AND recorded_at <= $3
        ORDER BY recorded_at DESC, id DESC
        LIMIT $4`,
      [opts.junctionId, opts.from, opts.to, opts.limit]
    );
    return result.rows.map((row) => ({ ...row, t: Number(row.t) }));
  },

  /**
   * Restart markers for the Analytics annotations: one `sys` row per junction
   * written when the simulator starts. Collapsed to distinct instants so 28
   * junctions starting together draw one tick, not 28.
   */
  async restarts(opts: { from: Date; to: Date; junctionId: string | null }): Promise<string[]> {
    const result = await pool.query<{ at: Date }>(
      `SELECT DISTINCT date_trunc('second', recorded_at) AS at
         FROM event_log
        WHERE tag = 'sys'
          AND msg LIKE 'Simulator started%'
          AND recorded_at >= $1
          AND recorded_at <= $2
          AND ($3::text IS NULL OR junction_id = $3)
        ORDER BY at ASC`,
      [opts.from, opts.to, opts.junctionId]
    );
    return result.rows.map((row) => row.at.toISOString());
  },
};
