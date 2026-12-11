/**
 * The windows the History page offers, in minutes.
 *
 * The backend owns the canonical list — `HISTORY_WINDOW_MINUTES` in
 * `backend/src/lib/history/windows.ts` — and the page keeps its own copy
 * rather than importing backend source into the browser bundle. A test checks
 * the two are equal, so they cannot drift.
 */

export const WINDOW_MINUTES = [5, 15, 30, 60, 120, 360, 720, 1440] as const;

export type WindowMinutes = (typeof WINDOW_MINUTES)[number];

/** What the page shows when `?win=` is missing or names a window it cannot serve. */
export const DEFAULT_WINDOW_MINUTES: WindowMinutes = 15;

/** One selector button per window, labelled from `history.window.*`. */
export const WINDOWS: ReadonlyArray<{ key: WindowMinutes; labelKey: string }> = WINDOW_MINUTES.map(
  (key) => ({ key, labelKey: `window.${key}` })
);

/**
 * The window `?win=` asks for. A value the page offers is honoured as it is;
 * anything else — missing, empty, or a window nobody serves — falls back.
 */
export function resolveWindow(value: string | null): WindowMinutes {
  const minutes = Number(value);
  return (WINDOW_MINUTES as readonly number[]).includes(minutes)
    ? (minutes as WindowMinutes)
    : DEFAULT_WINDOW_MINUTES;
}
