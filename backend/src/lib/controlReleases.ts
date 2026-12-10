/**
 * Controller releases, for the labelled deploy line on the Analytics trend
 * chart. This is a hand-maintained list rather than a table: a release is a
 * thing an operator did to the code, not something the simulation observes.
 *
 * `at` is the instant the change reached the running backend, in UTC.
 */
export interface ControlRelease {
  at: string;
  label: string;
}

export const CONTROL_RELEASES: readonly ControlRelease[] = [
  { at: '2026-12-10T07:15:36Z', label: 'Adaptive cyclic control deployed' },
];
