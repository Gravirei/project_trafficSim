import { z } from 'zod';
import { listMaintainers } from '../../../maintainers/roster';
import {
  MaintainerError,
  addLeave,
  checkShifts,
  coverage,
  removeLeave,
  schedule,
  setShifts,
  updateMaintainer,
  type ShiftChange,
} from '../../../maintainers/service';
import { onDutyCounts } from '../../../maintainers/coverage';
import { REST_HOURS, SHIFT_LABEL, shiftWindow, type ShiftKind } from '../../../maintainers/time';
import { text } from '../../../i18n/text';
import { KEYS, slotParams } from '../../../i18n/keys/cards';
import { KEYS as MAINTAINER_KEYS } from '../../../i18n/keys/maintainers';
import { objectSchema } from '../../tools/types';
import {
  auditMeta,
  fingerprint,
  type ActionDefinition,
  type ActionPreview,
  type Check,
  type DiffRow,
  type Fix,
  type PreviewText,
} from '../types';

/**
 * The schedule actions: shifts, leave and zone assignment.
 *
 * A preview runs the real rules and the real coverage counts, so the card says
 * what the week would look like, not what the model imagines.
 */

const KINDS = ['M', 'E', 'N'] as const;
type Kind = (typeof KINDS)[number];

const KIND_NAME: Record<Kind, string> = { M: 'Morning', E: 'Evening', N: 'Night' };

/** The weekday ids the message files use, Sunday first as Date.getUTCDay is. */
const WEEKDAY_IDS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

function weekday(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * A day as the message files render it: the weekday id and the day of the
 * month. The English sentence still comes from `weekday`, so the two can
 * never disagree about which day it is.
 */
function dayParts(day: string): { w: string; n: number } {
  const at = new Date(`${day}T00:00:00Z`);
  return { w: WEEKDAY_IDS[at.getUTCDay()], n: at.getUTCDate() };
}

/** A day as a card shows it on its own. */
function dayValue(day: string): PreviewText {
  return text(KEYS.value.day, weekday(day), dayParts(day));
}

function firstName(name: string): string {
  return name.split(' ')[0] ?? name;
}

function shiftName(kind: Kind | null): PreviewText {
  return text(KEYS.value.shift, kind ? KIND_NAME[kind] : 'Off', { kind: kind ?? '' });
}

const adminOnly = (actor: { role: string }): boolean => actor.role === 'ADMIN';

interface Person {
  id: number;
  username: string;
  fullName: string;
  status: string;
}

async function peopleByUsername(): Promise<Map<string, Person>> {
  const roster = await listMaintainers();
  return new Map(
    roster.map((person) => [
      person.username.toLowerCase(),
      {
        id: person.id,
        username: person.username,
        fullName: person.fullName,
        status: person.status,
      },
    ])
  );
}

/* ------------------------------------------------------------------ shifts */

const shiftChangeSchema = z.object({
  username: z.string().min(1).max(50),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  kind: z.enum(KINDS).nullable(),
});

const setShiftsSchema = z
  .object({
    changes: z.array(shiftChangeSchema).min(1).max(60),
  })
  .strict();

type ShiftRow = { userId: number; day: string; kind: ShiftKind };

/** The week as it would stand after the batch, per person. */
function mergedWeek(existing: ShiftRow[], changes: ShiftChange[]): Map<number, Map<string, Kind>> {
  const byUser = new Map<number, Map<string, Kind>>();
  for (const row of existing) {
    const days = byUser.get(row.userId) ?? new Map<string, Kind>();
    days.set(row.day, row.kind);
    byUser.set(row.userId, days);
  }
  for (const change of changes) {
    const days = byUser.get(change.userId) ?? new Map<string, Kind>();
    if (change.kind === null) days.delete(change.day);
    else days.set(change.day, change.kind);
    byUser.set(change.userId, days);
  }
  return byUser;
}

/** The two shifts a rest violation is about. */
function restPair(
  week: Map<string, Kind>,
  day: string
): { previous: { day: string; kind: Kind }; current: { day: string; kind: Kind } } | null {
  const rows = [...week.entries()]
    .map(([d, kind]) => ({ day: d, kind }))
    .sort(
      (a, b) =>
        shiftWindow(a.day, a.kind).start.getTime() - shiftWindow(b.day, b.kind).start.getTime()
    );
  const index = rows.findIndex((row) => row.day === day);
  if (index <= 0) return null;
  return { previous: rows[index - 1], current: rows[index] };
}

/** The rest rule in the demo's words, from the two shifts it is about. */
function restSentence(
  previous: { day: string; kind: Kind },
  current: { day: string; kind: Kind },
  person: Person
): PreviewText {
  const startAt = shiftWindow(current.day, current.kind).start.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Dhaka',
  });
  return text(
    KEYS.check.rest,
    `${weekday(current.day)}: ${firstName(person.fullName)}'s ${KIND_NAME[
      current.kind
    ].toLowerCase()} shift starts at ${startAt}, the moment ${weekday(
      previous.day
    )}'s ${KIND_NAME[previous.kind].toLowerCase()} ends. Minimum rest is ${REST_HOURS} h.`,
    {
      ...dayParts(current.day),
      name: firstName(person.fullName),
      kind: current.kind,
      time: startAt,
      pw: dayParts(previous.day).w,
      pn: dayParts(previous.day).n,
      pkind: previous.kind,
      hours: REST_HOURS,
    }
  );
}

/** How the cover of each shift changes, in the demo's words. */
function coverChecks(
  days: string[],
  before: Array<{ day: string; M: number; E: number; N: number }>,
  after: Array<{ day: string; M: number; E: number; N: number }>
): Check[] {
  const checks: Check[] = [];
  const count = (rows: typeof before, day: string, kind: Kind) =>
    rows.find((row) => row.day === day)?.[kind] ?? 0;

  for (const kind of KINDS) {
    const changed = days.filter((day) => count(before, day, kind) !== count(after, day, kind));
    if (changed.length === 0) continue;
    const from = changed.map((day) => count(before, day, kind));
    const to = changed.map((day) => count(after, day, kind));
    const label = `${KIND_NAME[kind]} cover ${changed.map(weekday).join(' and ')}`;
    const same = (values: number[]) => values.every((value) => value === values[0]);
    const daySlots = slotParams({
      names: ['w', 'n'],
      items: changed.map(dayParts),
      max: 7,
      sep: 'ws',
    });

    if (same(from) && same(to)) {
      checks.push({
        level: to[0] > 0 ? 'ok' : 'warn',
        text: text(KEYS.check.coverGoes, `${label} goes from ${from[0]} to ${to[0]}.`, {
          kind,
          ...daySlots,
          from: from[0],
          to: to[0],
        }),
      });
    } else {
      const covered = to.every((value) => value > 0);
      const detail = changed.map((day, i) => `${weekday(day)} ${from[i]} → ${to[i]}`).join(', ');
      checks.push({
        level: covered ? 'ok' : 'warn',
        text: text(
          covered ? KEYS.check.coverStill : KEYS.check.coverLeft,
          `${label} ${covered ? 'still covered' : 'left uncovered'} (${detail}).`,
          {
            kind,
            ...daySlots,
            ...slotParams({
              names: ['x', 'y', 'c'],
              items: changed.map((day, i) => ({
                ...dayParts(day),
                c: `${from[i]} → ${to[i]}`,
              })),
              max: 7,
              sep: 'xs',
            }),
          }
        ),
      });
    }
  }
  return checks;
}

/**
 * A swap that clears a rest clash: the person takes what a free colleague has
 * that day, and the colleague takes theirs. Only offered when the rules pass.
 */
async function swapFix(
  changes: ShiftChange[],
  userId: number,
  day: string,
  people: Map<string, Person>
): Promise<Fix | null> {
  const week = await schedule(day);
  const mine = week.shifts.find((row) => row.userId === userId && row.day === day);
  if (!mine) return null;
  const usernameOf = (id: number) =>
    [...people.values()].find((entry) => entry.id === id)?.username ?? '';

  for (const colleague of week.people) {
    if (colleague.id === userId) continue;
    if (colleague.status === 'suspended' || colleague.status === 'invited') continue;
    const theirs = week.shifts.find((row) => row.userId === colleague.id && row.day === day);
    if (!theirs || theirs.kind === mine.kind) continue;

    const candidate: ShiftChange[] = [
      ...changes,
      { userId, day, kind: theirs.kind },
      { userId: colleague.id, day, kind: mine.kind },
    ];
    const { violations } = await checkShifts(candidate);
    if (violations.length > 0) continue;

    return {
      id: `swap:${colleague.username}:${day}`,
      label: text(
        KEYS.fix.swap,
        `Swap ${weekday(day)} with ${firstName(colleague.fullName)}: ${KIND_NAME[
          mine.kind
        ].toLowerCase()} ↔ ${KIND_NAME[theirs.kind].toLowerCase()}`,
        {
          ...dayParts(day),
          name: firstName(colleague.fullName),
          mine: mine.kind,
          theirs: theirs.kind,
        }
      ),
      params: {
        changes: [
          ...changes
            .filter((change) => !(change.userId === userId && change.day === day))
            .map((change) => ({
              username: usernameOf(change.userId),
              day: change.day,
              kind: change.kind,
            })),
          { username: usernameOf(userId), day, kind: theirs.kind },
          { username: colleague.username, day, kind: mine.kind },
        ],
      },
    };
  }
  return null;
}

const setShiftsAction: ActionDefinition<typeof setShiftsSchema> = {
  kind: 'set_shifts',
  level: 1,
  description:
    'Changes the shift schedule. Name the person by username, the day as YYYY-MM-DD, and the shift (M morning, E evening, N night, or null for a day off). Nothing is applied until a person approves the card.',
  schema: setShiftsSchema,
  parameters: objectSchema(
    {
      changes: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            username: { type: 'string', description: 'The maintainer, by username.' },
            day: { type: 'string', description: 'The day, YYYY-MM-DD.' },
            kind: {
              type: 'string',
              enum: ['M', 'E', 'N'],
              nullable: true,
              description: 'M morning, E evening, N night, or null for a day off.',
            },
          },
          required: ['username', 'day', 'kind'],
          additionalProperties: false,
        },
      },
    },
    ['changes']
  ),
  keywords: ['shift', 'shifts', 'schedule', 'night', 'morning', 'evening', 'rota', 'duty'],
  allowed: adminOnly,

  async preview(_ctx, params): Promise<ActionPreview> {
    const people = await peopleByUsername();
    const checks: Check[] = [];
    const rows: DiffRow[] = [];
    const resolved: ShiftChange[] = [];
    const unknown: string[] = [];

    for (const change of params.changes) {
      const person = people.get(change.username.toLowerCase());
      if (!person) {
        unknown.push(change.username);
        continue;
      }
      resolved.push({ userId: person.id, day: change.day, kind: change.kind });
    }
    if (unknown.length > 0) {
      const names = unknown.join(', ');
      checks.push({
        level: 'bad',
        text: text(KEYS.check.unknownMaintainers, `No maintainer called ${names}.`, { names }),
      });
    }

    const days = [...new Set(resolved.map((change) => change.day))].sort();
    const week = await schedule(days[0] ?? null);
    const existing: ShiftRow[] = week.shifts;
    const working = week.people
      .filter((person) => person.status !== 'suspended' && person.status !== 'invited')
      .map((person) => person.id);
    const before = onDutyCounts({ days: week.days, shifts: existing, userIds: working });

    const current = mergedWeek(existing, []);
    for (const change of resolved) {
      const person = [...people.values()].find((entry) => entry.id === change.userId);
      if (!person) continue;
      const shared = resolved.filter((other) => other.day === change.day).length > 1;
      rows.push({
        label: shared
          ? text(KEYS.row.dayPerson, `${weekday(change.day)} · ${firstName(person.fullName)}`, {
              ...dayParts(change.day),
              name: firstName(person.fullName),
            })
          : dayValue(change.day),
        before: shiftName(current.get(change.userId)?.get(change.day) ?? null),
        after: shiftName(change.kind),
      });
    }

    const { violations } = await checkShifts(resolved);
    const merged = mergedWeek(existing, resolved);
    const fixes: Fix[] = [];
    for (const violation of violations) {
      const person = [...people.values()].find((entry) => entry.id === violation.userId);
      if (!person) continue;
      if (violation.message.key === MAINTAINER_KEYS.shift.rest) {
        const pair = restPair(merged.get(violation.userId) ?? new Map(), violation.day);
        checks.push({
          level: 'bad',
          text: pair ? restSentence(pair.previous, pair.current, person) : violation.message,
        });
        const fix = await swapFix(resolved, violation.userId, violation.day, people);
        if (fix) fixes.push(fix);
      } else {
        checks.push({ level: 'bad', text: violation.message });
      }
    }

    const afterShifts: ShiftRow[] = [
      ...existing.filter(
        (row) => !resolved.some((change) => change.userId === row.userId && change.day === row.day)
      ),
      ...resolved
        .filter((change): change is ShiftChange & { kind: Kind } => change.kind !== null)
        .map((change) => ({ userId: change.userId, day: change.day, kind: change.kind })),
    ];
    checks.push(
      ...coverChecks(
        days,
        before,
        onDutyCounts({ days: week.days, shifts: afterShifts, userIds: working })
      )
    );
    if (checks.length === 0) {
      checks.push({
        level: 'ok',
        text: text(KEYS.check.weekOk, 'The week still satisfies every rule.'),
      });
    }

    const names = [...new Set(resolved.map((change) => change.userId))]
      .map((id) => [...people.values()].find((entry) => entry.id === id)?.fullName ?? 'someone')
      .join(' and ');

    return {
      title: text(KEYS.title.shifts, `Change ${names}'s shifts`, { names }),
      verb: text(KEYS.verb.approve, 'Approve'),
      rows,
      checks,
      fixes,
      undoable: true,
      doneNote: text(KEYS.done.recorded, 'Recorded in the audit log.'),
      fingerprint: fingerprint({
        existing: existing.filter((row) => resolved.some((change) => change.userId === row.userId)),
        resolved,
      }),
    };
  },

  async execute(ctx, params) {
    const people = await peopleByUsername();
    const resolved: ShiftChange[] = [];
    for (const change of params.changes) {
      const person = people.get(change.username.toLowerCase());
      if (!person) throw new MaintainerError(404, `No maintainer called ${change.username}`);
      resolved.push({ userId: person.id, day: change.day, kind: change.kind });
    }

    // What each day held, so the undo can put it back.
    const week = await schedule(resolved[0].day);
    const previous = resolved.map((change) => ({
      userId: change.userId,
      day: change.day,
      kind:
        week.shifts.find((row) => row.userId === change.userId && row.day === change.day)?.kind ??
        null,
    }));

    const saved = await setShifts(ctx.actor, resolved, auditMeta(ctx));
    return { result: { saved: saved.saved }, undo: { changes: previous } };
  },

  async undo(ctx, undo) {
    const changes = (undo.changes as ShiftChange[] | undefined) ?? [];
    if (changes.length > 0) await setShifts(ctx.actor, changes, auditMeta(ctx));
  },
};

/* ------------------------------------------------------------------- leave */

const setLeaveSchema = z
  .object({
    username: z.string().min(1).max(50),
    fromDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    toDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    note: z.string().max(300).nullable().default(null),
  })
  .strict();

const setLeaveAction: ActionDefinition<typeof setLeaveSchema> = {
  kind: 'set_leave',
  level: 1,
  description:
    'Books leave for a maintainer between two days. A shift on those days is refused until the leave is removed.',
  schema: setLeaveSchema,
  parameters: objectSchema(
    {
      username: { type: 'string', description: 'The maintainer, by username.' },
      fromDay: { type: 'string', description: 'First day of leave, YYYY-MM-DD.' },
      toDay: { type: 'string', description: 'Last day of leave, YYYY-MM-DD.' },
      note: { type: 'string', description: 'Why, in a few words.' },
    },
    ['username', 'fromDay', 'toDay']
  ),
  keywords: ['leave', 'holiday', 'away', 'book'],
  allowed: adminOnly,

  async preview(_ctx, params): Promise<ActionPreview> {
    const people = await peopleByUsername();
    const person = people.get(params.username.toLowerCase());
    if (!person) {
      return {
        title: text(KEYS.title.leave, 'Book leave'),
        verb: text(KEYS.verb.approve, 'Approve'),
        rows: [],
        checks: [
          {
            level: 'bad',
            text: text(KEYS.check.noMaintainer, `No maintainer called ${params.username}.`, {
              username: params.username,
            }),
          },
        ],
        undoable: false,
        fingerprint: fingerprint(params),
      };
    }

    const rows: DiffRow[] = [
      { label: text(KEYS.row.from, 'From'), before: '—', after: dayValue(params.fromDay) },
      { label: text(KEYS.row.to, 'To'), before: '—', after: dayValue(params.toDay) },
    ];
    if (params.note) {
      rows.push({ label: text(KEYS.row.note, 'Note'), before: '—', after: params.note });
    }

    const checks: Check[] = [];
    if (params.toDay < params.fromDay) {
      checks.push({
        level: 'bad',
        text: text(KEYS.check.leaveOrder, 'The last day cannot be before the first.'),
      });
    }
    const week = await schedule(params.fromDay);
    const clashing = week.shifts.filter(
      (row) => row.userId === person.id && row.day >= params.fromDay && row.day <= params.toDay
    );
    if (clashing.length > 0) {
      const name = firstName(person.fullName);
      checks.push({
        level: 'warn',
        text: text(
          KEYS.check.leaveClash,
          `${name} already has ${clashing
            .map((row) => `${SHIFT_LABEL[row.kind].toLowerCase()} on ${weekday(row.day)}`)
            .join(', ')}. Those shifts stay until they are cleared.`,
          {
            name,
            ...slotParams({
              names: ['k', 'w', 'n'],
              items: clashing.map((row) => ({ k: row.kind, ...dayParts(row.day) })),
              max: 7,
              sep: 'ks',
            }),
          }
        ),
      });
    }
    if (checks.length === 0) {
      checks.push({
        level: 'ok',
        text: text(KEYS.check.noShiftBooked, 'No shift is booked on those days.'),
      });
    }

    return {
      title: text(KEYS.title.leaveNamed, `Book leave for ${person.fullName}`, {
        name: person.fullName,
      }),
      verb: text(KEYS.verb.approve, 'Approve'),
      rows,
      checks,
      undoable: true,
      doneNote: text(KEYS.done.recorded, 'Recorded in the audit log.'),
      fingerprint: fingerprint({ person: person.id, ...params }),
    };
  },

  async execute(ctx, params) {
    const people = await peopleByUsername();
    const person = people.get(params.username.toLowerCase());
    if (!person) throw new MaintainerError(404, `No maintainer called ${params.username}`);
    const entry = await addLeave(
      ctx.actor,
      {
        userId: person.id,
        fromDay: params.fromDay,
        toDay: params.toDay,
        note: params.note,
      },
      auditMeta(ctx)
    );
    return { result: { leaveId: entry.id }, undo: { leaveId: entry.id } };
  },

  async undo(ctx, undo) {
    if (typeof undo.leaveId === 'string')
      await removeLeave(ctx.actor, undo.leaveId, auditMeta(ctx));
  },
};

/* ------------------------------------------------------------- zone assign */

const assignZoneSchema = z
  .object({
    username: z.string().min(1).max(50),
    zone: z.string().min(1).max(60),
    role: z.enum(['primary', 'backup']).nullable(),
  })
  .strict();

async function findZone(name: string) {
  const zones = await coverage();
  return zones.find(
    (entry) =>
      entry.name.toLowerCase() === name.toLowerCase() ||
      entry.slug.toLowerCase() === name.toLowerCase()
  );
}

const assignZoneAction: ActionDefinition<typeof assignZoneSchema> = {
  kind: 'assign_zone',
  level: 1,
  description:
    'Puts a maintainer in a zone as primary or backup, or takes them out of it. Name the zone, for example "West".',
  schema: assignZoneSchema,
  parameters: objectSchema(
    {
      username: { type: 'string', description: 'The maintainer, by username.' },
      zone: { type: 'string', description: 'The zone name, for example West.' },
      role: {
        type: 'string',
        enum: ['primary', 'backup'],
        nullable: true,
        description: 'primary, backup, or null to take them out of the zone.',
      },
    },
    ['username', 'zone', 'role']
  ),
  keywords: ['zone', 'assign', 'primary', 'backup', 'coverage'],
  allowed: adminOnly,

  async preview(_ctx, params): Promise<ActionPreview> {
    const people = await peopleByUsername();
    const person = people.get(params.username.toLowerCase());
    const zone = await findZone(params.zone);

    if (!person || !zone) {
      return {
        title: text(KEYS.title.assign, 'Change a zone assignment'),
        verb: text(KEYS.verb.approve, 'Approve'),
        rows: [],
        checks: [
          {
            level: 'bad',
            text: !person
              ? text(KEYS.check.noMaintainer, `No maintainer called ${params.username}.`, {
                  username: params.username,
                })
              : text(KEYS.check.noZone, `No zone called ${params.zone}.`, { zone: params.zone }),
          },
        ],
        undoable: false,
        fingerprint: fingerprint(params),
      };
    }

    const mine = (await listMaintainers()).find((entry) => entry.id === person.id);
    const currentRole = mine?.zones.find((entry) => entry.zoneId === zone.zoneId)?.role ?? null;

    const checks: Check[] = [];
    if (person.status === 'suspended') {
      checks.push({
        level: 'bad',
        text: text(
          KEYS.check.suspendedCoversNothing,
          `${person.fullName} is suspended and covers nothing.`,
          { name: person.fullName }
        ),
      });
    }
    if (person.status === 'invited') {
      checks.push({
        level: 'warn',
        text: text(
          KEYS.check.inviteNotAccepted,
          `${person.fullName} has not accepted the invite yet.`,
          { name: person.fullName }
        ),
      });
    }
    if (params.role === 'primary' && currentRole !== 'primary' && zone.primaries.length > 0) {
      const names = zone.primaries.map((entry) => firstName(entry.name)).join(', ');
      checks.push({
        level: 'warn',
        text: text(
          KEYS.check.twoPrimaries,
          `${zone.name} will have two primaries (${names} and ${firstName(person.fullName)}).`,
          { zone: zone.name, names, name: firstName(person.fullName) }
        ),
      });
    }
    if (params.role === 'backup' && currentRole !== 'backup' && zone.backups.length > 0) {
      const names = zone.backups.map((entry) => firstName(entry.name)).join(', ');
      checks.push({
        level: 'warn',
        text: text(KEYS.check.backupExists, `${zone.name} already has a backup (${names}).`, {
          zone: zone.name,
          names,
        }),
      });
    }
    if (checks.length === 0) {
      const codes = zone.junctions.join(', ');
      checks.push({
        level: 'ok',
        text: text(
          KEYS.check.zoneCovers,
          `${zone.name} covers ${zone.junctions.length} junctions: ${codes}.`,
          { zone: zone.name, count: zone.junctions.length, codes }
        ),
      });
    }

    const roleName = (role: 'primary' | 'backup' | null) =>
      text(
        KEYS.value.role,
        role === 'primary' ? 'Primary' : role === 'backup' ? 'Backup' : 'Not assigned',
        { role: role ?? '' }
      );

    return {
      title: params.role
        ? text(KEYS.title.assignTo, `Assign ${person.fullName} to ${zone.name}`, {
            name: person.fullName,
            zone: zone.name,
          })
        : text(KEYS.title.assignRemove, `Remove ${person.fullName} from ${zone.name}`, {
            name: person.fullName,
            zone: zone.name,
          }),
      verb: text(KEYS.verb.approve, 'Approve'),
      rows: [{ label: zone.name, before: roleName(currentRole), after: roleName(params.role) }],
      checks,
      undoable: true,
      doneNote: text(KEYS.done.recorded, 'Recorded in the audit log.'),
      fingerprint: fingerprint({ person: person.id, zone: zone.zoneId, currentRole }),
    };
  },

  async execute(ctx, params) {
    const people = await peopleByUsername();
    const person = people.get(params.username.toLowerCase());
    const zone = await findZone(params.zone);
    if (!person || !zone)
      throw new MaintainerError(404, 'That maintainer or zone no longer exists');

    const mine = (await listMaintainers()).find((entry) => entry.id === person.id);
    const before = (mine?.zones ?? []).map((entry) => ({ zoneId: entry.zoneId, role: entry.role }));
    const next = before.filter((entry) => entry.zoneId !== zone.zoneId);
    if (params.role) next.push({ zoneId: zone.zoneId, role: params.role });

    await updateMaintainer(ctx.actor, person.id, { zones: next }, auditMeta(ctx));
    return {
      result: { zone: zone.name, role: params.role },
      undo: { userId: person.id, zones: before },
    };
  },

  async undo(ctx, undo) {
    if (typeof undo.userId !== 'number') return;
    await updateMaintainer(
      ctx.actor,
      undo.userId,
      { zones: (undo.zones as Array<{ zoneId: number; role: 'primary' | 'backup' }>) ?? [] },
      auditMeta(ctx)
    );
  },
};

export const SCHEDULE_ACTIONS: ActionDefinition[] = [
  setShiftsAction,
  setLeaveAction,
  assignZoneAction,
];
