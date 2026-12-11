'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { ApiMaintainer, ApiMaintainerStatus } from '@/lib/api/types';
import { STATUS_KEY, available, avatarColour, initials, useMaintainerFormat } from './shared';

/**
 * The Team tab: everyone, filtered, as cards or as a table.
 */

const STATUS_ORDER: ApiMaintainerStatus[] = ['on', 'off', 'leave', 'invited', 'suspended'];

function Status({ status }: { status: ApiMaintainerStatus }) {
  const t = useTranslations('maintainers');
  return (
    <span className={`st ${status}`}>
      <i aria-hidden="true" />
      {t(STATUS_KEY[status])}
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
  const t = useTranslations('maintainers');
  const roleLabel = t(`roles.${role}`);
  return (
    <span className={`zc ${role === 'backup' ? 'backup' : ''}`} title={roleLabel}>
      <i style={{ background: color ?? 'var(--ink-3)' }} aria-hidden="true" />
      {name}
      {role === 'backup' && (
        <>
          {' · '}
          {roleLabel}
        </>
      )}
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
  const t = useTranslations('maintainers');
  const { lastLine, mmss, num } = useMaintainerFormat();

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
    <section className="pane" aria-label={t('tabs.team')}>
      <div className="toolbar">
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t('team.searchPlaceholder')}
          aria-label={t('team.searchLabel')}
        />
        <select
          value={zone ?? ''}
          onChange={(event) =>
            setZone(event.target.value === '' ? null : Number(event.target.value))
          }
          aria-label={t('team.zoneFilterLabel')}
        >
          <option value="">{t('team.allZones')}</option>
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
            {t('common.all')}
            <span className="n">{num(people.length)}</span>
          </button>
          {STATUS_ORDER.map((status) => (
            <button
              key={status}
              type="button"
              className="chip"
              aria-pressed={statuses.includes(status)}
              onClick={() => toggleStatus(status)}
            >
              {t(STATUS_KEY[status])}
              <span className="n">{num(counts.get(status) ?? 0)}</span>
            </button>
          ))}
        </div>
        <span className="sp" />
        <div className="seg" role="group" aria-label={t('team.viewLabel')}>
          <button type="button" aria-pressed={!table} onClick={() => setTable(false)}>
            {t('team.viewCards')}
          </button>
          <button type="button" aria-pressed={table} onClick={() => setTable(true)}>
            {t('team.viewTable')}
          </button>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="hint" style={{ padding: '24px 0' }}>
          {t('team.noMatch')}{' '}
          <button
            type="button"
            className="linkbtn"
            onClick={() => {
              setSearch('');
              setZone(null);
              setStatuses([]);
            }}
          >
            {t('team.clearFilters')}
          </button>
        </div>
      ) : table ? (
        <table className="tbl2">
          <thead>
            <tr>
              <th>{t('team.col.maintainer')}</th>
              <th>{t('team.col.status')}</th>
              <th>{t('team.col.zones')}</th>
              <th>{t('team.col.junctions')}</th>
              <th>{t('team.col.open')}</th>
              <th>{t('team.col.medianAck')}</th>
              <th>{t('team.col.lastActivity')}</th>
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
                <td className="num">{num(person.junctionCount)}</td>
                <td className="num">{num(person.openItems)}</td>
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
                    {person.status === 'invited' ? t('team.zonesAfterInvite') : t('team.noZones')}
                  </span>
                )}
              </div>

              <div className="figs">
                <div>
                  <b>{num(person.junctionCount)}</b>
                  <span>{t('team.figJunctions')}</span>
                </div>
                <div>
                  <b>{num(person.openItems)}</b>
                  <span>{t('team.figOpenItems')}</span>
                </div>
                <div>
                  <b>{mmss(person.medianAckSeconds)}</b>
                  <span>{t('team.figMedianAck')}</span>
                </div>
              </div>

              {available(person) && (
                <div className="load" title={t('team.workload', { count: person.openItems })}>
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
