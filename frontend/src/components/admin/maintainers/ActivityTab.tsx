'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ApiActivityEntry, ApiMaintainer } from '@/lib/api/types';
import {
  ACTIVITY_KINDS,
  avatarColour,
  dhakaDay,
  initials,
  todayDhaka,
  useMaintainerFormat,
} from './shared';

/**
 * The Activity tab: what maintainers did and what administrators did to them,
 * grouped by day. A mode change that is still in force is flagged with the
 * inbox suggestion that would undo it.
 */

/** A cell that a spreadsheet would read as a formula is neutralised. */
function cell(value: string): string {
  const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function ActivityTab({
  entries,
  people,
  userId,
  onUser,
  onToast,
}: {
  entries: ApiActivityEntry[];
  people: ApiMaintainer[];
  userId: number | null;
  onUser: (id: number | null) => void;
  onToast: (message: string) => void;
}) {
  const t = useTranslations('maintainers');
  const { clock, dayHeading, kindLabel } = useMaintainerFormat();

  const [kind, setKind] = useState('all');
  const today = todayDhaka();

  const nameOf = (entry: ApiActivityEntry): string => {
    if (entry.userId === null) return entry.username ?? t('activity.deletedUser');
    return (
      people.find((person) => person.id === entry.userId)?.fullName ??
      entry.username ??
      t('activity.deletedUser')
    );
  };

  const rows = useMemo(
    () =>
      entries.filter(
        (entry) =>
          (kind === 'all' || entry.kind === kind) && (userId === null || entry.userId === userId)
      ),
    [entries, kind, userId]
  );

  const days = useMemo(() => {
    const grouped = new Map<string, ApiActivityEntry[]>();
    for (const entry of rows) {
      const day = dhakaDay(entry.at);
      grouped.set(day, [...(grouped.get(day) ?? []), entry]);
    }
    return [...grouped.entries()].sort(([a], [b]) => (a < b ? 1 : -1));
  }, [rows]);

  const exportCsv = () => {
    const lines = [
      [
        t('activity.csv.when'),
        t('activity.csv.person'),
        t('activity.csv.kind'),
        t('activity.csv.junction'),
        t('activity.csv.what'),
        t('activity.csv.stillInForce'),
      ],
      ...rows.map((entry) => [
        entry.at,
        nameOf(entry),
        kindLabel(entry.kind),
        entry.junction ?? '',
        entry.text,
        entry.flagged ? t('activity.csv.yes') : t('activity.csv.no'),
      ]),
    ];
    const csv = lines.map((line) => line.map(cell).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `maintainer-activity-${today}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    onToast(t('toast.exported', { count: rows.length }));
  };

  return (
    <section className="pane" aria-label={t('tabs.activity')}>
      <div className="toolbar">
        <div className="chips">
          {ACTIVITY_KINDS.map(([key, keyPath]) => (
            <button
              key={key}
              type="button"
              className="chip"
              aria-pressed={kind === key}
              onClick={() => setKind(key)}
            >
              {t(keyPath)}
            </button>
          ))}
        </div>
        <select
          value={userId ?? ''}
          onChange={(event) =>
            onUser(event.target.value === '' ? null : Number(event.target.value))
          }
          aria-label={t('activity.personLabel')}
        >
          <option value="">{t('activity.everyone')}</option>
          {people.map((person) => (
            <option key={person.id} value={person.id}>
              {person.fullName}
            </option>
          ))}
        </select>
        <span className="sp" />
        <button
          type="button"
          className="btn ghost"
          onClick={exportCsv}
          disabled={rows.length === 0}
        >
          {t('activity.export')}
        </button>
      </div>

      <div className="feed">
        {days.length === 0 && <div className="hint">{t('activity.noMatch')}</div>}
        {days.map(([day, list]) => (
          <div key={day}>
            <div className="day">{dayHeading(day, today)}</div>
            {list.map((entry) => {
              const person = people.find((candidate) => candidate.id === entry.userId);
              const name = nameOf(entry);
              return (
                <div key={entry.id} className={`ev ${entry.flagged ? 'flag' : ''}`}>
                  <span className="t">{clock(entry.at)}</span>
                  <span
                    className="av sm"
                    style={{ background: person ? avatarColour(person.id) : 'var(--ink-3)' }}
                    aria-hidden="true"
                  >
                    {person ? initials(person.fullName) : name.slice(0, 1).toUpperCase()}
                  </span>
                  <div>
                    <b>{name}</b> {entry.text}
                    {entry.flagged && (
                      <div className="note">
                        {t('activity.notAdaptive', { junction: entry.junction ?? '' })}{' '}
                        <Link
                          href={
                            entry.suggestionId
                              ? `/app/inbox?folder=need&item=s:${entry.suggestionId}`
                              : '/app/inbox'
                          }
                        >
                          {t('activity.reviewSuggestion')}
                        </Link>
                      </div>
                    )}
                  </div>
                  <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    {entry.junction && <span className="code">{entry.junction}</span>}
                    <span className="k">{kindLabel(entry.kind)}</span>
                  </span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
}
