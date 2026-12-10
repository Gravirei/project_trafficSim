/**
 * The shared pieces of the Analytics and History queries: the filter, the
 * windowed average wait, and the row source that carries a per-snapshot step.
 *
 * `wait_avg` and `served` are cumulative since the simulator started, so the
 * average wait and the throughput are rebuilt from the windowed columns added
 * in V017. Rows written before that migration have no windowed value, and for
 * those the throughput is derived from the steps between consecutive readings
 * of the same counter — the same rule the approved demo used.
 */

export interface SnapshotFilter {
  from: Date;
  to: Date;
  junctionId: string | null;
  modes: string[] | null;
  /** A set of junctions, for a caller scoped to their own. Null means all. */
  junctionIds?: string[] | null;
}

/**
 * The average wait over a group of rows: the windowed mean where it exists,
 * and the stored running average only for rows that predate the columns.
 * `windowed_samples` / `legacy_samples` are returned alongside so the UI can
 * say which of the two it is showing.
 */
export const WINDOWED_WAIT = `
  CASE WHEN COUNT(*) FILTER (WHERE served_delta IS NOT NULL) > 0
       THEN COALESCE(SUM(wait_interval * served_delta) / NULLIF(SUM(served_delta), 0), 0)
       ELSE COALESCE(AVG(wait_avg) FILTER (WHERE served_delta IS NULL), 0)
  END`;

export function filterSql(params: unknown[], f: SnapshotFilter, alias = ''): string {
  const p = alias ? `${alias}.` : '';
  const clauses = [
    `${p}recorded_at >= $${params.push(f.from)}`,
    `${p}recorded_at <= $${params.push(f.to)}`,
  ];
  if (f.junctionId) clauses.push(`${p}junction_id = $${params.push(f.junctionId)}`);
  if (f.junctionIds) clauses.push(`${p}junction_id = ANY($${params.push(f.junctionIds)}::text[])`);
  if (f.modes) clauses.push(`${p}mode = ANY($${params.push(f.modes)}::text[])`);
  return clauses.join(' AND ');
}

/**
 * The rows a query aggregates over, without a derived step. Used by every
 * query that only reads the stored columns.
 */
export function rowsSource(params: unknown[], f: SnapshotFilter): string {
  return `SELECT recorded_at, junction_id, mode, queue_max, queue_avg,
                 served_delta, wait_interval, wait_avg
            FROM metrics_snapshots
           WHERE ${filterSql(params, f)}`;
}

/**
 * The same rows with a `step` column holding the vehicles served since the
 * previous snapshot — what throughput is summed from.
 *
 * A window that still holds pre-V017 rows has to derive the step from
 * consecutive readings of the cumulative counter, which costs a window
 * function over every such row. Splitting the two kinds apart is what lets the
 * derivation use `idx_metrics_legacy_steps`: the partial index only matches a
 * query that says `served_delta IS NULL`, and an index-only scan in
 * (junction_id, recorded_at) order is what removes the sort. Once the legacy
 * rows have aged past the retention window the derivation is skipped entirely.
 */
export function steppedRows(params: unknown[], f: SnapshotFilter, hasLegacy: boolean): string {
  const filter = filterSql(params, f);
  const windowed = `SELECT recorded_at, junction_id, mode, queue_max, queue_avg,
                           served_delta, wait_interval, wait_avg, served_delta AS step
                      FROM metrics_snapshots
                     WHERE ${filter}`;
  if (!hasLegacy) return windowed;

  return `${windowed} AND served_delta IS NOT NULL
       UNION ALL
       SELECT recorded_at, junction_id, mode, queue_max, queue_avg,
              NULL::integer, NULL::numeric, wait_avg,
              CASE WHEN prev_served IS NOT NULL
                    AND served > prev_served
                    AND served - prev_served <= 200
                   THEN served - prev_served
              END
         FROM (SELECT junction_id, recorded_at, mode, queue_max, queue_avg, wait_avg, served,
                      LAG(served) OVER (PARTITION BY junction_id ORDER BY recorded_at) AS prev_served
                 FROM metrics_snapshots
                WHERE ${filter} AND served_delta IS NULL) f`;
}
