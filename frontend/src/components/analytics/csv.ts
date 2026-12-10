import type { ApiTrendPoint } from '@/lib/api/types';

/**
 * CSV built in the browser from the series already on screen, so what is
 * downloaded is exactly what the chart shows — same window, same junction,
 * same mode filter.
 */

export type TrendMetric = 'avgWait' | 'avgQueue' | 'throughput' | 'peakQueue';

const METRIC_LABEL: Record<TrendMetric, string> = {
  avgWait: 'avg_wait_s',
  avgQueue: 'avg_queue_veh',
  throughput: 'throughput_veh_per_h',
  peakQueue: 'peak_queue_veh',
};

/** Quotes a field only when it needs it, and doubles any quote inside. */
export function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvRow(cells: unknown[]): string {
  return cells.map(csvCell).join(',');
}

/** One row per bucket, with every metric so the file stands on its own. */
export function trendCsv(points: ApiTrendPoint[]): string {
  const header = csvRow(['recorded_at', 'samples', ...Object.values(METRIC_LABEL)]);
  const rows = points.map((point) =>
    csvRow([
      point.t,
      point.samples,
      point.avgWait.toFixed(2),
      point.avgQueue.toFixed(2),
      point.throughput.toFixed(2),
      point.peakQueue,
    ])
  );
  return [header, ...rows].join('\n') + '\n';
}

export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
