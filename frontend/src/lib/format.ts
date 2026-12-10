/**
 * Formatters shared by the Analytics, History and Experiments pages.
 *
 * Every timestamp is rendered in the network's local time, Asia/Dhaka, so a
 * chart axis and the console clock agree. Fixing the zone here is what makes
 * the output identical on the server and in the browser.
 */

export const NETWORK_TIME_ZONE = 'Asia/Dhaka';

/** `15:40` — the axis label for an intra-day chart. */
export function fmtHour(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', {
    timeZone: NETWORK_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** `10 Dec` — the day a series point belongs to. */
export function fmtDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', {
    timeZone: NETWORK_TIME_ZONE,
    day: '2-digit',
    month: 'short',
  });
}

/** `10 Dec, 15:18:58` — a full instant, for table rows and tooltips. */
export function fmtTime(iso: string): string {
  return new Date(iso).toLocaleString('en-GB', {
    timeZone: NETWORK_TIME_ZONE,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/** `10 Dec, 15:18` — the same instant without the seconds. */
export function fmtTimeShort(iso: string): string {
  return new Date(iso).toLocaleString('en-GB', {
    timeZone: NETWORK_TIME_ZONE,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Thousands separators, so a throughput figure is readable at a glance. */
export function num(n: number): string {
  return Number(n).toLocaleString('en-US');
}

/** Percentage change from `b` to `a`. Zero when there is no baseline. */
export function pct(a: number, b: number): number {
  return b ? ((a - b) / b) * 100 : 0;
}

/** A value for a `datetime-local` input, in the network's local time. */
export function toLocalInput(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: NETWORK_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

/** The inverse of `toLocalInput`: a `datetime-local` value back to an instant. */
export function fromLocalInput(value: string): string {
  // The input carries no zone, so it is read as Dhaka wall-clock time.
  return new Date(`${value}:00+06:00`).toISOString();
}
