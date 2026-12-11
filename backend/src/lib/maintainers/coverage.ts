import { STATUS_LABEL, isAvailable, type MaintainerStatus } from './status';
import type { ShiftRow } from './shiftRules';
import { SHIFT_KINDS, type ShiftKind } from './time';

/**
 * Who covers which zone, and what is wrong with it right now.
 *
 * The wording is the approved demo's, so an operator reads the same sentence in
 * the console as in the design they signed off.
 */

export interface CoveragePerson {
  id: number;
  name: string;
  username: string;
  status: MaintainerStatus;
}

export interface ZoneInput {
  id: number;
  slug: string;
  name: string;
  description?: string | null;
  color: string | null;
  /** Junction codes in the zone. */
  junctions: string[];
}

export interface Assignment {
  zoneId: number;
  userId: number;
  role: 'primary' | 'backup';
}

export interface ZoneCoverage {
  zoneId: number;
  slug: string;
  name: string;
  description: string | null;
  color: string | null;
  junctions: string[];
  primaries: CoveragePerson[];
  backups: CoveragePerson[];
  /** Everyone covering the zone who is on shift this very moment. */
  onShiftNow: CoveragePerson[];
  warnings: Array<{ level: 'bad' | 'warn'; text: string }>;
}

function firstName(name: string): string {
  return name.split(' ')[0] ?? name;
}

function describe(person: CoveragePerson): string {
  return `${firstName(person.name)} ${STATUS_LABEL[person.status].toLowerCase()}`;
}

/** One zone's coverage, from its assignments and the people behind them. */
export function zoneCoverage(
  zone: ZoneInput,
  assignments: Assignment[],
  people: CoveragePerson[]
): ZoneCoverage {
  const byId = new Map(people.map((person) => [person.id, person]));
  const mine = assignments.filter((entry) => entry.zoneId === zone.id);
  const primaries = mine
    .filter((entry) => entry.role === 'primary')
    .map((entry) => byId.get(entry.userId))
    .filter((person): person is CoveragePerson => Boolean(person));
  const backups = mine
    .filter((entry) => entry.role === 'backup')
    .map((entry) => byId.get(entry.userId))
    .filter((person): person is CoveragePerson => Boolean(person));

  const onShiftNow = [...primaries, ...backups].filter((person) => person.status === 'on');
  const warnings: ZoneCoverage['warnings'] = [];

  if (onShiftNow.length === 0) {
    warnings.push({ level: 'bad', text: 'Nobody on shift for this zone right now.' });
  } else if (!primaries.some((person) => person.status === 'on')) {
    warnings.push({
      level: 'warn',
      text:
        primaries.length === 0
          ? 'Covered by the backup only: no primary assigned.'
          : `Covered by the backup only: ${primaries
              .map(
                (person) =>
                  `${firstName(person.name)} is ${STATUS_LABEL[person.status].toLowerCase()}`
              )
              .join(', ')}.`,
    });
  }

  if (backups.length === 0) {
    warnings.push({ level: 'warn', text: 'No backup assigned.' });
  } else if (!backups.some((person) => isAvailable(person.status))) {
    warnings.push({
      level: 'warn',
      text: `Backup unavailable (${backups.map(describe).join(', ')}).`,
    });
  }

  return {
    zoneId: zone.id,
    slug: zone.slug,
    name: zone.name,
    description: zone.description ?? null,
    color: zone.color,
    junctions: zone.junctions,
    primaries,
    backups,
    onShiftNow,
    warnings,
  };
}

export function buildCoverage(
  zones: ZoneInput[],
  assignments: Assignment[],
  people: CoveragePerson[]
): ZoneCoverage[] {
  return zones.map((zone) => zoneCoverage(zone, assignments, people));
}

/** The line shown when a zone needs nothing. */
export const COVERAGE_OK = 'Primary on shift and a backup available.';

export interface OnDuty {
  day: string;
  M: number;
  E: number;
  N: number;
}

/**
 * How many people are on duty for each shift on each day, which is what the
 * schedule's gap rows show. Suspended and invited accounts are not counted.
 */
export function onDutyCounts(opts: {
  days: string[];
  shifts: ShiftRow[];
  /** Only people who can actually work. */
  userIds: number[];
}): OnDuty[] {
  const counted = new Set(opts.userIds);
  return opts.days.map((day) => {
    const counts: Record<ShiftKind, number> = { M: 0, E: 0, N: 0 };
    for (const shift of opts.shifts) {
      if (shift.day !== day || !counted.has(shift.userId)) continue;
      counts[shift.kind]++;
    }
    return { day, ...counts };
  });
}

export { SHIFT_KINDS };
