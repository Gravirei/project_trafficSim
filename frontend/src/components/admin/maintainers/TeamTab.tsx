'use client';

import { useMemo, useState } from 'react';
import type { ApiMaintainer, ApiMaintainerStatus } from '@/lib/api/types';
import { STATUS_LABEL, available, avatarColour, initials, lastLine, mmss } from './shared';

/**
 * The Team tab: everyone, filtered, as cards or as a table.
 */

const STATUS_ORDER: ApiMaintainerStatus[] = ['on', 'off', 'leave', 'invited', 'suspended'];

function Status({ status }: { status: ApiMaintainerStatus }) {
  return (
    <span className={`st ${status}`}>
      <i aria-hidden="true" />
      {STATUS_LABEL[status]}
    </span>
  );
}

export function Avatar({
  person,
  size = '',
}: {
  person: { id: number; fullName: string; status: ApiMaintainerStatus };
  size?: '' | 'lg' | 'sm';
}) {
  return (
    <span
      className={`av ${size} ${available(person) ? '' : 'muted'}`}
      style={{ background: avatarColour(person.id) }}
      aria-hidden="true"
    >
      {initials(person.fullName)}
    </span>
  );
}

export function ZoneChip({
  name,
  color,
  role,
}: {
  name: string;
  color: string | null;
  role: 'primary' | 'backup';
}) {
  return (
    <span className={`zc ${role === 'backup' ? 'backup' : ''}`} title={role}>
      <i style={{ background: color ?? 'var(--ink-3)' }} aria-hidden="true" />
      {name}
      {role === 'backup' ? ' · backup' : ''}
    </span>
  );
}

export function TeamTab({
  people,
  zones,
  onOpen,
}: {
  people: ApiMaintainer[];
  zones: Array<{ id: number; name: string }>;
  onOpen: (id: number) => void;
}) {
  const [search, setSearch] = useState('');
  const [zone, setZone] = useState<number | null>(null);
  const [statuses, setStatuses] = useState<ApiMaintainerStatus[]>([]);
  const [table, setTable] = useState(false);

  const counts = useMemo(() => {
    const map = new Map<ApiMaintainerStatus, number>();
    for (const person of people) map.set(person.status, (map.get(person.status) ?? 0) + 1);
    return map;
  }, [people]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return people.filter((person) => {
      if (statuses.length > 0 && !statuses.includes(person.status)) return false;
      if (zone !== null && !person.zones.some((entry) => entry.zoneId === zone)) return false;
      if (!needle) return true;
      const haystack = [
        person.fullName,
        person.username,
        person.title ?? '',
        ...person.zones.flatMap((entry) => entry.junctions),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [people, search, statuses, zone]);

  const maxOpen = Math.max(1, ...people.map((person) => person.openItems));

  const toggleStatus = (status: ApiMaintainerStatus) =>
    setStatuses((current) =>
      current.includes(status) ? current.filter((entry) => entry !== status) : [...current, status]
    );

  return (
    <section className="pane" aria-label="Team">
      <div className="toolbar">
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search name, username, junction…"
          aria-label="Search maintainers"
        />
        <select
          value={zone ?? ''}
          onChange={(event) =>
            setZone(event.target.value === '' ? null : Number(event.target.value))
          }
          aria-label="Filter by zone"
        >
          <option value="">All zones</option>
          {zones.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name}
            </option>
          ))}
        </select>
        <div className="chips">
          <button
            type="button"
            className="chip"
            aria-pressed={statuses.length === 0}
            onClick={() => setStatuses([])}
          >
            All<span className="n">{people.length}</span>
          </button>
          {STATUS_ORDER.map((status) => (
            <button
              key={status}
              type="button"
              className="chip"
              aria-pressed={statuses.includes(status)}
              onClick={() => toggleStatus(status)}
            >
              {STATUS_LABEL[status]}
              <span className="n">{counts.get(status) ?? 0}</span>
            </button>
          ))}
        </div>
        <span className="sp" />
        <div className="seg" role="group" aria-label="View">
          <button type="button" aria-pressed={!table} onClick={() => setTable(false)}>
            Cards
          </button>
          <button type="button" aria-pressed={table} onClick={() => setTable(true)}>
            Table
          </button>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="hint" style={{ padding: '24px 0' }}>
          No maintainers match.{' '}
          <button
            type="button"
            className="linkbtn"
            onClick={() => {
              setSearch('');
              setZone(null);
              setStatuses([]);
            }}
          >
            Clear filters
          </button>
        </div>
      ) : table ? (
        <table className="tbl2">
          <thead>
            <tr>
              <th>Maintainer</th>
              <th>Status</th>
              <th>Zones</th>
              <th>Junctions</th>
              <th>Open</th>
              <th>Median ack</th>
              <th>Last activity</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((person) => (
              <tr key={person.id} onClick={() => onOpen(person.id)}>
                <td>
                  <div className="who">
                    <Avatar person={person} size="sm" />
                    <div>
                      <b>{person.fullName}</b>
                      <span>
                        @{person.username}
                        {person.title ? ` · ${person.title}` : ''}
                      </span>
                    </div>
                  </div>
                </td>
                <td>
                  <Status status={person.status} />
                </td>
                <td>
                  <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                    {person.zones.map((entry) => (
                      <ZoneChip
                        key={entry.zoneId}
                        name={entry.name}
                        color={entry.color}
                        role={entry.role}
                      />
                    ))}
                    {person.zones.length === 0 && <span className="hint">—</span>}
                  </div>
                </td>
                <td className="num">{person.junctionCount}</td>
                <td className="num">{person.openItems}</td>
                <td className="num">{mmss(person.medianAckSeconds)}</td>
                <td style={{ fontSize: 12.5, color: 'var(--ink-2)' }}>{lastLine(person)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="cards">
          {filtered.map((person) => (
            <button
              key={person.id}
              type="button"
              className={`card ${available(person) ? '' : 'dim'}`}
              onClick={() => onOpen(person.id)}
            >
              <div className="top">
                <Avatar person={person} />
                <div>
                  <div className="nm">{person.fullName}</div>
                  <div className="sub">
                    @{person.username}
                    {person.title ? ` · ${person.title}` : ''}
                  </div>
                </div>
                <span className="sp" />
                <Status status={person.status} />
              </div>

              <div className="zones">
                {person.zones.length > 0 ? (
                  person.zones
                    .slice()
                    .sort((a, b) => (a.role === 'primary' ? -1 : b.role === 'primary' ? 1 : 0))
                    .map((entry) => (
                      <ZoneChip
                        key={entry.zoneId}
                        name={entry.name}
                        color={entry.color}
                        role={entry.role}
                      />
                    ))
                ) : (
                  <span className="hint">
                    {person.status === 'invited'
                      ? 'Zones are assigned once the invite is accepted'
                      : 'No zones'}
                  </span>
                )}
              </div>

              <div className="figs">
                <div>
                  <b>{person.junctionCount}</b>
                  <span>junctions</span>
                </div>
                <div>
                  <b>{person.openItems}</b>
                  <span>open items</span>
                </div>
                <div>
                  <b>{mmss(person.medianAckSeconds)}</b>
                  <span>median ack</span>
                </div>
              </div>

              {available(person) && (
                <div className="load" title={`Workload: ${person.openItems} open items`}>
                  <i
                    style={{
                      width: `${(person.openItems / maxOpen) * 100}%`,
                      background:
                        person.openItems > 5
                          ? 'var(--pink-2)'
                          : person.openItems > 3
                            ? '#f2c14b'
                            : 'var(--mint-2)',
                    }}
                  />
                </div>
              )}

              <div className="last">{lastLine(person)}</div>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
