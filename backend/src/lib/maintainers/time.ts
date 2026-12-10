/**
 * Shift times, in one place.
 *
 * Every shift is worked in Rajshahi time: morning 06–14, evening 14–22, night
 * 22–06, and the night shift belongs to the day it starts on — so at 02:00 it
 * is still last night's shift.
 */

export type ShiftKind = 'M' | 'E' | 'N';

export const TIME_ZONE = 'Asia/Dhaka';
/** UTC offset of Rajshahi, which has no daylight saving. */
const OFFSET = '+06:00';

/** The hours each shift covers, as [from, to) in Dhaka local time. */
export const SHIFT_HOURS: Record<ShiftKind, { from: number; to: number }> = {
  M: { from: 6, to: 14 },
  E: { from: 14, to: 22 },
  // Ends the next day.
  N: { from: 22, to: 6 },
};

export const SHIFT_KINDS: ShiftKind[] = ['M', 'E', 'N'];

export const SHIFT_LABEL: Record<ShiftKind, string> = {
  M: 'Morning',
  E: 'Evening',
  N: 'Night',
};

/** The rest a maintainer must have between one shift ending and the next starting. */
export const REST_HOURS = 8;

const DAY_MS = 24 * 3_600_000;

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** The Dhaka calendar day and hour of an instant. */
export function dhakaParts(at: Date): { day: string; hour: number } {
  const shifted = new Date(at.getTime() + 6 * 3_600_000);
  return {
    day: shifted.toISOString().slice(0, 10),
    hour: shifted.getUTCHours(),
  };
}

/** A calendar day moved by whole days. */
export function addDays(day: string, delta: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  return new Date(at.getTime() + delta * DAY_MS).toISOString().slice(0, 10);
}

/** The Monday of the week a day falls in. */
export function weekStart(day: string): string {
  const at = new Date(`${day}T00:00:00Z`);
  const weekday = (at.getUTCDay() + 6) % 7; // Monday is 0
  return addDays(day, -weekday);
}

/** The seven days of a week, Monday first. */
export function weekDays(monday: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** Which shift is being worked at this instant, and the day it belongs to. */
export function shiftCovering(at: Date): { day: string; kind: ShiftKind } {
  const { day, hour } = dhakaParts(at);
  if (hour >= SHIFT_HOURS.M.from && hour < SHIFT_HOURS.M.to) return { day, kind: 'M' };
  if (hour >= SHIFT_HOURS.E.from && hour < SHIFT_HOURS.E.to) return { day, kind: 'E' };
  if (hour >= SHIFT_HOURS.N.from) return { day, kind: 'N' };
  // Before 06:00 it is still the night shift that started yesterday.
  return { day: addDays(day, -1), kind: 'N' };
}

/** The absolute instants a shift starts and ends at. */
export function shiftWindow(day: string, kind: ShiftKind): { start: Date; end: Date } {
  const hours = SHIFT_HOURS[kind];
  const start = new Date(`${day}T${pad(hours.from)}:00:00${OFFSET}`);
  const endDay = hours.to <= hours.from ? addDays(day, 1) : day;
  const end = new Date(`${endDay}T${pad(hours.to)}:00:00${OFFSET}`);
  return { start, end };
}
