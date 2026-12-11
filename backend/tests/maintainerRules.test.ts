import { derivedStatus, isAvailable, STATUS_LABEL } from '../src/lib/maintainers/status';
import {
  shiftCovering,
  shiftWindow,
  weekDays,
  weekStart,
  addDays,
  SHIFT_HOURS,
} from '../src/lib/maintainers/time';
import { validateShifts, type ShiftRow } from '../src/lib/maintainers/shiftRules';
import { buildCoverage, onDutyCounts, COVERAGE_OK } from '../src/lib/maintainers/coverage';
import type { CoveragePerson } from '../src/lib/maintainers/coverage';

/**
 * The maintainer rules, as pure functions: what a status is, when a week of
 * shifts is acceptable, and what is wrong with a zone's coverage.
 */

describe('the derived status', () => {
  it('is checked in order', () => {
    expect(derivedStatus({ suspended: true, openInvite: true, onLeave: true, onShift: true })).toBe(
      'suspended'
    );
    expect(
      derivedStatus({ suspended: false, openInvite: true, onLeave: true, onShift: true })
    ).toBe('invited');
    expect(
      derivedStatus({ suspended: false, openInvite: false, onLeave: true, onShift: true })
    ).toBe('leave');
    expect(
      derivedStatus({ suspended: false, openInvite: false, onLeave: false, onShift: true })
    ).toBe('on');
    expect(
      derivedStatus({ suspended: false, openInvite: false, onLeave: false, onShift: false })
    ).toBe('off');
  });

  it('counts only on-shift and off-shift people as available', () => {
    expect(isAvailable('on')).toBe(true);
    expect(isAvailable('off')).toBe(true);
    expect(isAvailable('leave')).toBe(false);
    expect(isAvailable('invited')).toBe(false);
    expect(isAvailable('suspended')).toBe(false);
  });

  it('labels every status', () => {
    expect(STATUS_LABEL.on).toBe('On shift');
    expect(STATUS_LABEL.off).toBe('Off shift');
    expect(STATUS_LABEL.leave).toBe('On leave');
    expect(STATUS_LABEL.invited).toBe('Invited');
    expect(STATUS_LABEL.suspended).toBe('Suspended');
  });
});

describe('shift times', () => {
  it('puts the night shift on the day it starts', () => {
    // 02:00 Dhaka on the 11th is still the night shift of the 10th.
    const at = new Date('2026-12-10T20:00:00Z'); // 02:00 Dhaka on the 11th
    expect(shiftCovering(at)).toEqual({ day: '2026-12-10', kind: 'N' });
  });

  it('covers each shift in its own hours', () => {
    expect(shiftCovering(new Date('2026-12-10T00:30:00Z'))).toEqual({
      day: '2026-12-10',
      kind: 'M',
    }); // 06:30
    expect(shiftCovering(new Date('2026-12-10T09:00:00Z'))).toEqual({
      day: '2026-12-10',
      kind: 'E',
    }); // 15:00
    expect(shiftCovering(new Date('2026-12-10T16:30:00Z'))).toEqual({
      day: '2026-12-10',
      kind: 'N',
    }); // 22:30
  });

  it('ends the night shift the next morning', () => {
    const window = shiftWindow('2026-12-10', 'N');
    expect(window.start.toISOString()).toBe('2026-12-10T16:00:00.000Z');
    expect(window.end.toISOString()).toBe('2026-12-11T00:00:00.000Z');
    expect(SHIFT_HOURS.N.to).toBe(6);
  });

  it('finds the Monday of a week', () => {
    expect(weekStart('2026-12-10')).toBe('2026-12-07');
    expect(weekDays('2026-12-07')).toHaveLength(7);
    expect(weekDays('2026-12-07')[6]).toBe('2026-12-13');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('the shift rules', () => {
  const user = { id: 1, name: 'Rafiqul Islam', status: 'active' as const, invited: false };
  const row = (day: string, kind: ShiftRow['kind'], userId = 1): ShiftRow => ({
    userId,
    day,
    kind,
  });

  it('accepts a week with enough rest', () => {
    expect(
      validateShifts({
        proposed: [row('2026-12-07', 'M'), row('2026-12-08', 'M')],
        existing: [],
        leaves: [],
        users: [user],
      })
    ).toEqual([]);
  });

  it('refuses a night shift followed by a morning shift', () => {
    const violations = validateShifts({
      proposed: [row('2026-12-07', 'N'), row('2026-12-08', 'M')],
      existing: [],
      leaves: [],
      users: [user],
    });
    expect(violations).toHaveLength(1);
    expect(violations[0].day).toBe('2026-12-08');
    expect(violations[0].message.text).toContain('rest');
  });

  it('allows exactly eight hours of rest', () => {
    // Evening ends 22:00; the next morning starts 06:00.
    expect(
      validateShifts({
        proposed: [row('2026-12-07', 'E'), row('2026-12-08', 'M')],
        existing: [],
        leaves: [],
        users: [user],
      })
    ).toEqual([]);
  });

  it('refuses a shift on a leave day', () => {
    const violations = validateShifts({
      proposed: [row('2026-12-08', 'M')],
      existing: [],
      leaves: [{ userId: 1, fromDay: '2026-12-07', toDay: '2026-12-09' }],
      users: [user],
    });
    expect(violations).toHaveLength(1);
    expect(violations[0].message.text).toContain('on leave');
  });

  it('refuses shifts for an invited or a suspended maintainer', () => {
    const invited = validateShifts({
      proposed: [row('2026-12-08', 'M')],
      existing: [],
      leaves: [],
      users: [{ ...user, invited: true }],
    });
    expect(invited[0].message.text).toContain('invite');

    const suspended = validateShifts({
      proposed: [row('2026-12-08', 'M')],
      existing: [],
      leaves: [],
      users: [{ ...user, status: 'suspended' }],
    });
    expect(suspended[0].message.text).toContain('suspended');
  });

  it('returns every violation, not just the first', () => {
    const violations = validateShifts({
      proposed: [row('2026-12-07', 'N'), row('2026-12-08', 'M'), row('2026-12-09', 'M')],
      existing: [],
      leaves: [{ userId: 1, fromDay: '2026-12-09', toDay: '2026-12-09' }],
      users: [user],
    });
    // The rest violation and the leave violation.
    expect(violations).toHaveLength(2);
  });

  it('checks the batch against what is already saved', () => {
    const violations = validateShifts({
      proposed: [row('2026-12-08', 'M')],
      existing: [row('2026-12-07', 'N')],
      leaves: [],
      users: [user],
    });
    expect(violations).toHaveLength(1);
    expect(violations[0].message.text).toContain('rest');
  });

  it('does not count a shift the batch replaces', () => {
    expect(
      validateShifts({
        proposed: [row('2026-12-07', 'M')],
        existing: [row('2026-12-07', 'N')],
        leaves: [],
        users: [user],
      })
    ).toEqual([]);
  });
});

describe('the coverage model', () => {
  const zone = { id: 1, slug: 'west', name: 'West', color: '#7d8cff', junctions: ['T01', 'T02'] };
  const person = (id: number, name: string, status: CoveragePerson['status']): CoveragePerson => ({
    id,
    name,
    username: name.split(' ')[0].toLowerCase(),
    status,
  });

  const onShift = person(1, 'Rafiqul Islam', 'on');
  const offShift = person(2, 'Nusrat Jahan', 'off');
  const onLeave = person(3, 'Shirin Akter', 'leave');

  it('says nothing is wrong when a primary is on shift and a backup can cover', () => {
    const [coverage] = buildCoverage(
      [zone],
      [
        { zoneId: 1, userId: 1, role: 'primary' },
        { zoneId: 1, userId: 2, role: 'backup' },
      ],
      [onShift, offShift]
    );
    expect(coverage.warnings).toEqual([]);
    expect(coverage.onShiftNow.map((p) => p.id)).toEqual([1]);
  });

  it('warns when nobody is on shift', () => {
    const [coverage] = buildCoverage(
      [zone],
      [
        { zoneId: 1, userId: 1, role: 'primary' },
        { zoneId: 1, userId: 2, role: 'backup' },
      ],
      [person(1, 'Rafiqul Islam', 'off'), person(2, 'Nusrat Jahan', 'off')]
    );
    expect(coverage.warnings[0].level).toBe('bad');
    expect(coverage.warnings[0].text).toMatchObject({
      key: 'server.maintainers.coverage.nobodyOnShift',
      text: 'Nobody on shift for this zone right now.',
    });
  });

  it('says when only the backup is covering', () => {
    const [coverage] = buildCoverage(
      [zone],
      [
        { zoneId: 1, userId: 1, role: 'primary' },
        { zoneId: 1, userId: 2, role: 'backup' },
      ],
      [person(1, 'Rafiqul Islam', 'leave'), person(2, 'Nusrat Jahan', 'on')]
    );
    expect(coverage.warnings[0].text.text).toBe('Covered by the backup only: Rafiqul is on leave.');
  });

  it('says when only the backup is covering and no primary is assigned', () => {
    const [coverage] = buildCoverage(
      [zone],
      [{ zoneId: 1, userId: 2, role: 'backup' }],
      [person(2, 'Nusrat Jahan', 'on')]
    );
    expect(coverage.warnings[0].text.text).toBe('Covered by the backup only: no primary assigned.');
  });

  it('says when no backup is assigned', () => {
    const [coverage] = buildCoverage(
      [zone],
      [{ zoneId: 1, userId: 1, role: 'primary' }],
      [onShift]
    );
    expect(coverage.warnings.map((w) => w.text.text)).toEqual(['No backup assigned.']);
  });

  it('says when the backup cannot cover', () => {
    const [coverage] = buildCoverage(
      [zone],
      [
        { zoneId: 1, userId: 1, role: 'primary' },
        { zoneId: 1, userId: 3, role: 'backup' },
      ],
      [onShift, onLeave]
    );
    expect(coverage.warnings.map((w) => w.text.text)).toEqual([
      'Backup unavailable (Shirin on leave).',
    ]);
  });

  it('shows the all-clear line as the demo words it', () => {
    expect(COVERAGE_OK).toBe('Primary on shift and a backup available.');
  });

  it('counts who is on duty per shift', () => {
    const counts = onDutyCounts({
      days: ['2026-12-07', '2026-12-08'],
      shifts: [
        { userId: 1, day: '2026-12-07', kind: 'M' },
        { userId: 2, day: '2026-12-07', kind: 'M' },
        { userId: 1, day: '2026-12-08', kind: 'N' },
        { userId: 9, day: '2026-12-07', kind: 'E' },
      ],
      userIds: [1, 2],
    });
    expect(counts).toEqual([
      { day: '2026-12-07', M: 2, E: 0, N: 0 },
      { day: '2026-12-08', M: 0, E: 0, N: 1 },
    ]);
  });
});
