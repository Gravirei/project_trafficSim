'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import type { ApiActivityEntry, ApiMaintainer } from '@/lib/api/types';
import {
  ACTIVITY_KINDS,
  avatarColour,
  clock,
  dayHeading,
  dhakaDay,
  initials,
  todayDhaka,
} from './shared';

/**
 * The Activity tab: what maintainers did and what administrators did to them,
 * grouped by day. A mode change that is still in force is flagged with the
 * inbox suggestion that would undo it.
 */

const KIND_TEXT = new Map(ACTIVITY_KINDS);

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
  const [kind, setKind] = useState('all');
  const today = todayDhaka();

  const nameOf = (entry: ApiActivityEntry): string => {
    if (entry.userId === null) return entry.username ?? 'deleted user';
    return (
      people.find((person) => person.id === entry.userId)?.fullName ??
      entry.username ??
      'deleted user'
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
      ['When', 'Person', 'Kind', 'Junction', 'What', 'Still in force'],
      ...rows.map((entry) => [
        entry.at,
        nameOf(entry),
        entry.kind,
        entry.junction ?? '',
        entry.text,
        entry.flagged ? 'yes' : 'no',
      ]),
    ];
    const csv = lines.map((line) => line.map(cell).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `maintainer-activity-${today}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    onToast(`Exported ${rows.length} entries`);
  };

  return (
    <section className="pane" aria-label="Activity">
      <div className="toolbar">
        <div className="chips">
          {ACTIVITY_KINDS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className="chip"
              aria-pressed={kind === key}
              onClick={() => setKind(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <select
          value={userId ?? ''}
          onChange={(event) =>
            onUser(event.target.value === '' ? null : Number(event.target.value))
          }
          aria-label="Person"
        >
          <option value="">Everyone</option>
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
          Export CSV
        </button>
      </div>

      <div className="feed">
        {days.length === 0 && <div className="hint">No activity matches.</div>}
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
                        {entry.junction} is still not on adaptive control.{' '}
                        <Link
                          href={
                            entry.suggestionId
                              ? `/app/inbox?folder=need&item=s:${entry.suggestionId}`
                              : '/app/inbox'
                          }
                        >
                          Review the suggestion in the inbox →
                        </Link>
                      </div>
                    )}
                  </div>
                  <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    {entry.junction && <span className="code">{entry.junction}</span>}
                    <span className="k">{KIND_TEXT.get(entry.kind) ?? entry.kind}</span>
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
