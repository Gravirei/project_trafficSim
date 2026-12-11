import { REST_HOURS, SHIFT_LABEL, shiftWindow, type ShiftKind } from './time';
import { text, type I18nText } from '../i18n/text';
import { KEYS } from '../i18n/keys/maintainers';

/**
 * The rules a week of shifts has to satisfy, applied before anything is saved.
 *
 * Every violation is returned with a message an operator can act on, because a
 * save that fails with only the first problem sends them round the loop once
 * per mistake. The message is a key with its parameters, so the console writes
 * it in the reader's language; the English sentence travels beside it.
 */

export interface ShiftRow {
  userId: number;
  /** A calendar day in Dhaka, as YYYY-MM-DD. */
  day: string;
  kind: ShiftKind;
}

export interface ProposedShift {
  userId: number;
  day: string;
  /** null clears the day, which is how a saved shift is taken back. */
  kind: ShiftKind | null;
}

export interface LeaveRow {
  userId: number;
  fromDay: string;
  toDay: string;
}

export interface ShiftUser {
  id: number;
  name: string;
  status: 'active' | 'suspended';
  /** An invite that has not been accepted yet. */
  invited: boolean;
}

export interface ShiftViolation {
  userId: number;
  day: string;
  message: I18nText;
}

function firstName(name: string): string {
  return name.split(' ')[0] ?? name;
}

/**
 * Checks a batch against the shifts already saved and the leave in force.
 *
 * `proposed` replaces whatever is saved for the same person and day, so the
 * rules are checked against the week as it would be after the save.
 */
export function validateShifts(opts: {
  proposed: ProposedShift[];
  existing: ShiftRow[];
  leaves: LeaveRow[];
  users: ShiftUser[];
}): ShiftViolation[] {
  const violations: ShiftViolation[] = [];
  const users = new Map(opts.users.map((user) => [user.id, user]));

  // The week as it would stand after the save: the batch wins on a day, and a
  // cleared day is no longer there.
  const byUser = new Map<number, Map<string, ShiftRow>>();
  for (const row of opts.existing) {
    const days = byUser.get(row.userId) ?? new Map<string, ShiftRow>();
    days.set(row.day, row);
    byUser.set(row.userId, days);
  }
  for (const row of opts.proposed) {
    const days = byUser.get(row.userId) ?? new Map<string, ShiftRow>();
    if (row.kind === null) days.delete(row.day);
    else days.set(row.day, { userId: row.userId, day: row.day, kind: row.kind });
    byUser.set(row.userId, days);
  }

  for (const row of opts.proposed) {
    if (row.kind === null) continue;
    const user = users.get(row.userId);
    if (!user) {
      violations.push({
        userId: row.userId,
        day: row.day,
        message: text(KEYS.shift.unknown, 'Unknown maintainer.'),
      });
      continue;
    }
    if (user.status === 'suspended') {
      violations.push({
        userId: row.userId,
        day: row.day,
        message: text(
          KEYS.shift.suspended,
          `${firstName(user.name)} is suspended and cannot be given shifts.`,
          { name: firstName(user.name) }
        ),
      });
    }
    if (user.invited) {
      violations.push({
        userId: row.userId,
        day: row.day,
        message: text(
          KEYS.shift.invited,
          `${firstName(user.name)} has not accepted the invite yet.`,
          {
            name: firstName(user.name),
          }
        ),
      });
    }
    const leave = opts.leaves.find(
      (entry) => entry.userId === row.userId && row.day >= entry.fromDay && row.day <= entry.toDay
    );
    if (leave) {
      violations.push({
        userId: row.userId,
        day: row.day,
        message: text(
          KEYS.shift.leave,
          `${firstName(user.name)} is on leave ${leave.fromDay} to ${leave.toDay}.`,
          { name: firstName(user.name), from: leave.fromDay, to: leave.toDay }
        ),
      });
    }
  }

  for (const [userId, days] of byUser) {
    const user = users.get(userId);
    if (!user) continue;
    const rows = [...days.values()].sort(
      (a, b) =>
        shiftWindow(a.day, a.kind).start.getTime() - shiftWindow(b.day, b.kind).start.getTime()
    );

    for (let i = 1; i < rows.length; i++) {
      const previous = rows[i - 1];
      const current = rows[i];
      const gapMs =
        shiftWindow(current.day, current.kind).start.getTime() -
        shiftWindow(previous.day, previous.kind).end.getTime();
      if (gapMs < REST_HOURS * 3_600_000) {
        const hours = Math.max(0, Math.round(gapMs / 3_600_000));
        violations.push({
          userId,
          day: current.day,
          message: text(
            KEYS.shift.rest,
            `Only ${hours} h rest after the ${SHIFT_LABEL[previous.kind].toLowerCase()} shift on ${previous.day}; at least ${REST_HOURS} h is required.`,
            { hours, kind: previous.kind, day: previous.day, min: REST_HOURS }
          ),
        });
      }
    }
  }

  return violations;
}
