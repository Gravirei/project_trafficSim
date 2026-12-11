/**
 * The windows the History page offers and the navigate tool may ask for.
 *
 * One list, so the two cannot drift: the tool normalises what a person says
 * to the nearest of these, the page renders exactly these, and a test checks
 * the page's own list against this one.
 */
export const HISTORY_WINDOW_MINUTES = [5, 15, 30, 60, 120, 360, 720, 1440] as const;

export type HistoryWindowMinutes = (typeof HISTORY_WINDOW_MINUTES)[number];

/** Up to this long the API returns every snapshot; beyond it, buckets. */
export const RAW_WINDOW_MAX_MINUTES = 30;

/** How many points a downsampled window returns, at most. */
export const DOWNSAMPLED_POINTS = 360;

/** The bucket width that keeps a window at or under the point budget. */
export function bucketSecondsFor(windowMinutes: number): number {
  if (windowMinutes <= RAW_WINDOW_MAX_MINUTES) return 0;
  return Math.ceil((windowMinutes * 60) / DOWNSAMPLED_POINTS);
}

/** The supported window nearest to what was asked for, and whether it moved. */
export function nearestHistoryWindow(minutes: number): {
  minutes: HistoryWindowMinutes;
  rounded: boolean;
} {
  let best: HistoryWindowMinutes = HISTORY_WINDOW_MINUTES[0];
  for (const candidate of HISTORY_WINDOW_MINUTES) {
    const distance = Math.abs(Math.log(candidate) - Math.log(Math.max(minutes, 1)));
    const bestDistance = Math.abs(Math.log(best) - Math.log(Math.max(minutes, 1)));
    if (distance < bestDistance) best = candidate;
  }
  return { minutes: best, rounded: best !== minutes };
}

/** "2h", "120m", "120", "90 minutes", "2 hours", "half an hour" — or null. */
export function parseDuration(text: string): number | null {
  const raw = text.trim().toLowerCase();
  if (raw === '') return null;

  if (/^(half an hour|half-hour|a half hour)$/.test(raw)) return 30;
  if (/^(an hour|one hour)$/.test(raw)) return 60;
  if (/^(a quarter of an hour|quarter of an hour)$/.test(raw)) return 15;

  const match = raw.match(
    /^(\d+(?:[.,]\d+)?)\s*(h|hr|hrs|hour|hours|m|min|mins|minute|minutes|s|sec|secs|second|seconds)?$/
  );
  if (!match) return null;
  const value = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = match[2] ?? 'm';
  if (unit.startsWith('h')) return Math.round(value * 60);
  if (unit.startsWith('s')) return Math.max(1, Math.round(value / 60));
  return Math.round(value);
}
