'use client';

import { useMemo, useState } from 'react';
import { fmtTime, num } from '@/lib/format';
import type { ApiHistoryRow } from '@/lib/api/types';

const COLUMNS = {
  t: 'Time',
  mode: 'Mode',
  phase: 'Phase',
  iv: 'Signal',
  q: 'Queue by approach',
  qm: 'Longest',
  w: 'Avg wait',
  s: 'Served',
  ped: 'Ped',
  pre: 'Preempt',
} as const;

export type ColumnKey = keyof typeof COLUMNS;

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
      return row.queue_max;
    case 'w':
      return row.wait_interval ?? row.wait_avg;
    case 's':
      return row.served;
    case 'ped':
      return row.ped_active ? 1 : 0;
    case 'pre':
      return row.preempt_active ? 1 : 0;
  }
}

/** The wait a row can honestly report: the windowed one when it has one. */
export function rowWait(row: ApiHistoryRow): { value: number; windowed: boolean } {
  return row.wait_interval === null
    ? { value: row.wait_avg, windowed: false }
    : { value: row.wait_interval, windowed: true };
}

interface Props {
  rows: ApiHistoryRow[];
  legs: string[];
  selectedAt: string | null;
  onSelect: (recordedAt: string) => void;
  exportUrl: string;
}

export function HistoryTable({ rows, legs, selectedAt, onSelect, exportUrl }: Props) {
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

  const cell = (row: ApiHistoryRow, key: ColumnKey) => {
    switch (key) {
      case 't':
        return <span className="mono">{fmtTime(row.recorded_at)}</span>;
      case 'mode':
        return <span className={`chip ${row.mode}`}>{row.mode}</span>;
      case 'phase':
        return `P${row.phase + 1}`;
      case 'iv':
        return <span className={`sigpill ${row.interval}`}>{row.interval}</span>;
      case 'q':
        return (
          <span className="qcells">
            {row.queues.map((value, i) => (
              <span
                key={i}
                title={legs[i] ?? `approach ${i + 1}`}
                style={{
                  color: value > 12 ? '#e2588f' : value > 6 ? 'var(--warn-ink)' : 'var(--good-ink)',
                }}
              >
                {value}
              </span>
            ))}
          </span>
        );
      case 'qm':
        return row.queue_max;
      case 'w': {
        const wait = rowWait(row);
        return (
          <span
            title={
              wait.windowed
                ? 'Mean wait of the vehicles served since the previous snapshot'
                : 'Running average since the simulator started — this row predates the windowed columns'
            }
          >
            {wait.value.toFixed(1)} s{wait.windowed ? '' : ' *'}
          </span>
        );
      }
      case 's':
        return num(row.served);
      case 'ped':
        return row.ped_active ? 'yes' : '—';
      case 'pre':
        return row.preempt_active ? 'yes' : '—';
    }
  };

  return (
    <>
      <div className="panel-h">
        <span className="t">Snapshots</span>
        <span className="r">
          <span>
            {rows.length} rows
            {rows.length > 0 && (
              <>
                {' · '}
                {fmtTime(rows[0].recorded_at)} → {fmtTime(rows[rows.length - 1].recorded_at)}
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
              Columns ▾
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
                    {COLUMNS[key]}
                  </label>
                ))}
              </div>
            )}
          </div>
          <a className="btn" href={exportUrl} download>
            Export CSV
          </a>
        </span>
      </div>
      <div className="panel-b">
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
                    {COLUMNS[key]}
                    {sort.key === key ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sorted.map((row) => (
                <tr
                  key={row.id}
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
