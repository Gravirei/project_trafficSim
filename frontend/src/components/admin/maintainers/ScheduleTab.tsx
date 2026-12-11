'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useServerText } from '@/lib/i18n/serverText';
import type { ApiMaintainer, ApiSchedule, ApiShiftViolation } from '@/lib/api/types';
import { Avatar } from './TeamTab';
import { todayDhaka, useMaintainerFormat } from './shared';

/**
 * The Schedule tab: a week grid, one row per maintainer, where a click cycles
 * a cell and the whole week is saved as a batch. Rule violations come back from
 * the server and land on the cells that broke them.
 */

const KINDS = ['M', 'E', 'N'] as const;
const KIND_KEY: Record<string, string> = {
  M: 'schedule.kind.M',
  E: 'schedule.kind.E',
  N: 'schedule.kind.N',
};
const CELL_KEY: Record<string, string> = {
  M: 'schedule.cell.M',
  E: 'schedule.cell.E',
  N: 'schedule.cell.N',
};

function shiftWeek(monday: string, weeks: number): string {
  const at = new Date(`${monday}T00:00:00Z`);
  return new Date(at.getTime() + weeks * 7 * 86_400_000).toISOString().slice(0, 10);
}

function isoWeek(day: string): string {
  const target = new Date(`${day}T00:00:00Z`);
  target.setUTCDate(target.getUTCDate() + 3 - ((target.getUTCDay() + 6) % 7));
  const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4));
  const week =
    1 + Math.round((target.getTime() - firstThursday.getTime()) / (7 * 86_400_000) - 0.5);
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export function ScheduleTab({
  schedule,
  roster,
  onLoad,
  onSave,
  onDiscard,
  violations,
  busy,
}: {
  schedule: ApiSchedule | null;
  roster: ApiMaintainer[];
  onLoad: (week: string) => Promise<void>;
  onSave: (
    changes: Array<{ userId: number; day: string; kind: 'M' | 'E' | 'N' | null }>
  ) => Promise<boolean>;
  onDiscard: () => void;
  violations: ApiShiftViolation[];
  busy: boolean;
}) {
  const t = useTranslations('maintainers');
  const serverText = useServerText();
  const { dayLabel, hour, num, weekday } = useMaintainerFormat();

  const [changes, setChanges] = useState<Record<string, 'M' | 'E' | 'N' | null>>({});
  const today = useMemo(() => todayDhaka(), []);

  useEffect(() => {
    setChanges({});
  }, [schedule?.week]);

  if (!schedule) {
    return (
      <section className="pane" aria-label={t('tabs.schedule')}>
        <div className="hint">{t('schedule.loading')}</div>
      </section>
    );
  }

  const leaveOn = (userId: number, day: string): boolean =>
    schedule.leave.some(
      (entry) => entry.userId === userId && day >= entry.fromDay && day <= entry.toDay
    );

  const current = (userId: number, day: string): 'M' | 'E' | 'N' | null => {
    const key = `${userId}:${day}`;
    if (key in changes) return changes[key];
    return (
      schedule.shifts.find((shift) => shift.userId === userId && shift.day === day)?.kind ?? null
    );
  };

  const cycle = (userId: number, day: string) => {
    const now = current(userId, day);
    const next = now === null ? 'M' : now === 'M' ? 'E' : now === 'E' ? 'N' : null;
    setChanges((pending) => ({ ...pending, [`${userId}:${day}`]: next }));
  };

  const broken = new Set(violations.map((entry) => `${entry.userId}:${entry.day}`));
  const rows = roster.filter((person) => person.status !== 'suspended');

  return (
    <section className="pane" aria-label={t('tabs.schedule')}>
      <div className="toolbar">
        <b style={{ fontSize: 15 }}>
          {t('schedule.weekOf', {
            start: dayLabel(schedule.days[0]),
            end: dayLabel(schedule.days[6]),
            year: schedule.days[6].slice(0, 4),
          })}
        </b>
        <span className="hint">
          {t('schedule.hint')} {t('schedule.hours.M', { start: hour(6), end: hour(14) })} ·{' '}
          {t('schedule.hours.E', { start: hour(14), end: hour(22) })} ·{' '}
          {t('schedule.hours.N', { start: hour(22), end: hour(6) })}
        </span>
        <span className="sp" />
        <button
          type="button"
          className="btn ghost"
          onClick={() => void onLoad(isoWeek(shiftWeek(schedule.week, -1)))}
        >
          {t('schedule.previous')}
        </button>
        <button
          type="button"
          className="btn ghost"
          onClick={() => void onLoad(isoWeek(shiftWeek(schedule.week, 1)))}
        >
          {t('schedule.next')}
        </button>
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table className="sched">
          <thead>
            <tr>
              <th />
              {schedule.days.map((day) => (
                <th key={day} className={day === today ? 'today' : ''}>
                  {weekday(day)}
                  {day === today && (
                    <>
                      {' · '}
                      {t('schedule.todayMark')}
                    </>
                  )}
                  <span className="d">{day.slice(8)}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((person) => (
              <tr key={person.id}>
                <td className="p">
                  <div className="who">
                    <Avatar person={person} size="sm" />
                    <div>
                      <b style={{ fontSize: 13 }}>{person.fullName}</b>
                      <span>
                        {person.zones.length > 0
                          ? person.zones.map((zone) => zone.name).join(' · ')
                          : '—'}
                      </span>
                    </div>
                  </div>
                </td>
                {schedule.days.map((day) => {
                  const onLeave = leaveOn(person.id, day);
                  const locked = onLeave || person.status === 'invited';
                  const kind = current(person.id, day);
                  const state = onLeave
                    ? t('schedule.state.leave')
                    : kind
                      ? t(KIND_KEY[kind])
                      : t('schedule.state.off');
                  return (
                    <td key={day} className={day === today ? 'today' : ''}>
                      <button
                        type="button"
                        className={`cell ${onLeave ? 'L' : (kind ?? '')} ${
                          broken.has(`${person.id}:${day}`) ? 'bad' : ''
                        }`}
                        disabled={locked}
                        onClick={() => cycle(person.id, day)}
                        aria-label={t('schedule.cellLabel', {
                          name: person.fullName,
                          day: weekday(day),
                          state,
                        })}
                      >
                        {onLeave ? t('schedule.cell.leave') : kind ? t(CELL_KEY[kind]) : '—'}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
            <tr>
              <td colSpan={8} style={{ height: 8 }} />
            </tr>
            {KINDS.map((kind) => (
              <tr className="covrow" key={kind}>
                <td className="p">{t('schedule.onDuty', { shift: t(KIND_KEY[kind]) })}</td>
                {schedule.days.map((day) => {
                  const count = schedule.onDuty.find((entry) => entry.day === day)?.[kind] ?? 0;
                  return (
                    <td key={day} className={day === today ? 'today' : ''}>
                      <div
                        className={`covn ${count === 0 ? 'zero' : count === 1 ? 'one' : ''}`}
                        title={t('schedule.onDutyCount', { count })}
                      >
                        {count === 0 ? t('schedule.gapCell') : num(count)}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="keys">
        <span>
          <i
            style={{
              background: 'color-mix(in srgb, #f2c14b 30%, transparent)',
              borderColor: '#f2c14b',
            }}
            aria-hidden="true"
          />
          {t('schedule.kind.M')}
        </span>
        <span>
          <i
            style={{
              background: 'color-mix(in srgb, #7d8cff 30%, transparent)',
              borderColor: '#7d8cff',
            }}
            aria-hidden="true"
          />
          {t('schedule.kind.E')}
        </span>
        <span>
          <i style={{ background: '#3c50b6', borderColor: '#3c50b6' }} aria-hidden="true" />
          {t('schedule.kind.N')}
        </span>
        <span>
          <i style={{ borderColor: 'var(--rule)' }} aria-hidden="true" />
          {t('schedule.legendOff')}
        </span>
        <span>
          <i
            style={{
              background:
                'repeating-linear-gradient(135deg, transparent 0 3px, var(--ink-3) 3px 4px)',
              borderColor: 'var(--rule)',
            }}
            aria-hidden="true"
          />
          {t('schedule.legendLeave')}
        </span>
        <span className="hint">{t('schedule.coverageHint')}</span>
      </div>

      {violations.length > 0 && (
        <div className="warnline bad" role="alert">
          {violations.map((violation, index) => (
            <div key={index}>{serverText(violation.message)}</div>
          ))}
        </div>
      )}

      {Object.keys(changes).length > 0 && (
        <div className="savebar">
          <b>{t('common.unsaved')}</b>
          <span className="hint">
            {t('schedule.cells', { count: Object.keys(changes).length })}
          </span>
          <span className="sp" />
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              setChanges({});
              onDiscard();
            }}
          >
            {t('common.discard')}
          </button>
          <button
            type="button"
            className="btn solid"
            disabled={busy}
            onClick={async () => {
              const saved = await onSave(
                Object.entries(changes).map(([key, kind]) => {
                  const [userId, day] = key.split(':');
                  return { userId: Number(userId), day, kind };
                })
              );
              if (saved) setChanges({});
            }}
          >
            {t('common.save')}
          </button>
        </div>
      )}
    </section>
  );
}
