'use client';

import { useMemo, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { NETWORK_TIME_ZONE } from '@/lib/format';
import type { ApiHistoryResponse, ApiHistoryRow } from '@/lib/api/types';

const COLUMNS = {
  t: 'table.columns.t',
  mode: 'table.columns.mode',
  phase: 'table.columns.phase',
  iv: 'table.columns.iv',
  q: 'table.columns.q',
  qm: 'table.columns.qm',
  w: 'table.columns.w',
  s: 'table.columns.s',
  ped: 'table.columns.ped',
  pre: 'table.columns.pre',
} as const;

/** The note shown when a long window came back as buckets rather than snapshots. */
const DOWNSAMPLED_KEY = 'table.downsampled';

export type ColumnKey = keyof typeof COLUMNS;

const MODE_KEY: Record<string, string> = {
  actuated: 'modeNames.actuated',
  ai: 'modeNames.ai',
  fixed: 'modeNames.fixed',
  manual: 'modeNames.manual',
};

const STAMP = {
  timeZone: NETWORK_TIME_ZONE,
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
} as const;
const ONE_DP = { minimumFractionDigits: 1, maximumFractionDigits: 1 } as const;

const DEFAULT_COLUMNS: Record<ColumnKey, boolean> = {
  t: true,
  mode: true,
  phase: true,
  iv: true,
  q: true,
  qm: true,
  w: true,
  s: false,
  ped: false,
  pre: false,
};

type SortKey = 't' | 'mode' | 'phase' | 'iv' | 'q' | 'qm' | 'w' | 's' | 'ped' | 'pre';

/** A number the row really carries; a bucket may not fill every column. */
function numeric(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function sortValue(row: ApiHistoryRow, key: SortKey): number | string {
  switch (key) {
    case 't':
      return Date.parse(row.recorded_at);
    case 'mode':
      return row.mode;
    case 'phase':
      return row.phase;
    case 'iv':
      return row.interval;
    case 'q':
    case 'qm':
      return numeric(row.queue_max) ?? 0;
    case 'w':
      return row.wait_interval ?? row.wait_avg ?? 0;
    case 's':
      return numeric(row.served) ?? 0;
    case 'ped':
      return row.ped_active ? 1 : 0;
    case 'pre':
      return row.preempt_active ? 1 : 0;
  }
}

/** The wait a row can honestly report: the windowed one when it has one. */
export function rowWait(row: ApiHistoryRow): { value: number; windowed: boolean } {
  const windowed = typeof row.wait_interval === 'number';
  return windowed
    ? { value: row.wait_interval as number, windowed: true }
    : { value: row.wait_avg, windowed: false };
}

interface Props {
  rows: ApiHistoryRow[];
  legs: string[];
  selectedAt: string | null;
  onSelect: (recordedAt: string) => void;
  /** The response's meta; `bucketed` says these rows are buckets. */
  meta?: ApiHistoryResponse['meta'] | null;
  exportUrl: string;
}

export function HistoryTable({ rows, legs, selectedAt, onSelect, meta, exportUrl }: Props) {
  const t = useTranslations('history');
  const format = useFormatter();
  const [columns, setColumns] = useState(DEFAULT_COLUMNS);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 't', dir: -1 });
  const [menuOpen, setMenuOpen] = useState(false);

  const visible = useMemo(
    () => (Object.keys(COLUMNS) as ColumnKey[]).filter((key) => columns[key]),
    [columns]
  );

  const sorted = useMemo(
    () =>
      [...rows].sort((a, b) => {
        const va = sortValue(a, sort.key);
        const vb = sortValue(b, sort.key);
        return (va > vb ? 1 : va < vb ? -1 : 0) * sort.dir;
      }),
    [rows, sort]
  );

  const modeName = (mode: string) => (MODE_KEY[mode] ? t(MODE_KEY[mode]) : mode);

  const cell = (row: ApiHistoryRow, key: ColumnKey) => {
    switch (key) {
      case 't':
        return <span className="mono">{format.dateTime(new Date(row.recorded_at), STAMP)}</span>;
      case 'mode':
        return <span className={`chip ${row.mode}`}>{modeName(row.mode)}</span>;
      case 'phase':
        return `P${row.phase + 1}`;
      case 'iv':
        return <span className={`sigpill ${row.interval}`}>{row.interval}</span>;
      case 'q':
        return (
          <span className="qcells">
            {(row.queues ?? []).map((value, i) => (
              <span
                key={i}
                title={legs[i] ?? t('table.approachFallback', { index: i + 1 })}
                style={{
                  color: value > 12 ? '#e2588f' : value > 6 ? 'var(--warn-ink)' : 'var(--good-ink)',
                }}
              >
                {format.number(value)}
              </span>
            ))}
          </span>
        );
      case 'qm': {
        const longest = numeric(row.queue_max);
        return longest === null ? '—' : format.number(longest);
      }
      case 'w': {
        const wait = rowWait(row);
        const value = numeric(wait.value);
        return (
          <span title={wait.windowed ? t('table.waitWindowed') : t('table.waitLegacy')}>
            {value === null
              ? '—'
              : t('valueWithUnit', {
                  value: format.number(value, ONE_DP),
                  unit: t('units.s'),
                })}
            {wait.windowed ? '' : ' *'}
          </span>
        );
      }
      case 's': {
        const served = numeric(row.served);
        return served === null ? '—' : format.number(served);
      }
      case 'ped':
        return row.ped_active ? t('yes') : '—';
      case 'pre':
        return row.preempt_active ? t('yes') : '—';
    }
  };

  return (
    <>
      <div className="panel-h">
        <span className="t">{t('snapshots.title')}</span>
        <span className="r">
          <span>
            {t('table.rows', { count: rows.length })}
            {rows.length > 0 && (
              <>
                {' · '}
                {format.dateTime(new Date(rows[0].recorded_at), STAMP)} →{' '}
                {format.dateTime(new Date(rows[rows.length - 1].recorded_at), STAMP)}
              </>
            )}
          </span>
          <div className={`colpick${menuOpen ? ' open' : ''}`}>
            <button
              type="button"
              className="btn ghost"
              aria-haspopup="true"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              {t('table.columnsButton')}
            </button>
            {menuOpen && (
              <div className="menu">
                {(Object.keys(COLUMNS) as ColumnKey[]).map((key) => (
                  <label key={key}>
                    <input
                      type="checkbox"
                      checked={columns[key]}
                      onChange={(event) =>
                        setColumns((prev) => ({ ...prev, [key]: event.target.checked }))
                      }
                    />
                    {t(COLUMNS[key])}
                  </label>
                ))}
              </div>
            )}
          </div>
          <a className="btn" href={exportUrl} download>
            {t('table.export')}
          </a>
        </span>
      </div>
      <div className="panel-b">
        {meta?.bucketed && <p className="datanote">{t(DOWNSAMPLED_KEY)}</p>}
        <div className="tablewrap">
          <table className="grid">
            <thead>
              <tr>
                {visible.map((key) => (
                  <th
                    key={key}
                    aria-sort={
                      sort.key === key ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined
                    }
                    onClick={() =>
                      setSort((prev) =>
                        prev.key === key ? { key, dir: prev.dir === 1 ? -1 : 1 } : { key, dir: -1 }
                      )
                    }
                  >
                    {t(COLUMNS[key])}
                    {sort.key === key ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sorted.map((row) => (
                <tr
                  key={`${row.id}-${row.recorded_at}`}
                  className={row.recorded_at === selectedAt ? 'sel' : undefined}
                  onClick={() => onSelect(row.recorded_at)}
                >
                  {visible.map((key) => (
                    <td key={key}>{cell(row, key)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
