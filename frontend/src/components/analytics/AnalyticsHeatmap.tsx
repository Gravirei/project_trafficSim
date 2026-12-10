'use client';

import { useMemo } from 'react';
import { fmtDay, fmtHour } from '@/lib/format';
import type { ApiAnalyticsHeatmap } from '@/lib/api/types';

/** Mint → amber → pink, the same scale the legend draws. */
function heatColour(value: number, max: number): string {
  const t = Math.min(1, value / max);
  return t < 0.5
    ? `color-mix(in srgb, #3fcfb6 ${100 - t * 200}%, #f2c14b)`
    : `color-mix(in srgb, #f2c14b ${200 - t * 200}%, #e2588f)`;
}

interface Props {
  heatmap: ApiAnalyticsHeatmap | null;
  selectedJunctionId: string;
  onFocus: (junctionId: string) => void;
}

/**
 * Average queue per junction per hour. Every junction stays on screen even
 * when one is focused, because the point of the panel is the comparison; the
 * focused row is outlined instead of filtered away.
 */
export function AnalyticsHeatmap({ heatmap, selectedJunctionId, onFocus }: Props) {
  const model = useMemo(() => {
    if (!heatmap || heatmap.cells.length === 0) return null;

    const byJunction = new Map<
      string,
      { code: string; name: string; cells: Map<string, number> }
    >();
    for (const cell of heatmap.cells) {
      let row = byJunction.get(cell.junctionId);
      if (!row) {
        row = { code: cell.code, name: cell.name, cells: new Map() };
        byJunction.set(cell.junctionId, row);
      }
      row.cells.set(cell.hour, cell.avgQueue);
    }

    const rows = [...byJunction.entries()].sort((a, b) => a[1].code.localeCompare(b[1].code));
    const max = Math.max(...heatmap.cells.map((c) => c.avgQueue));
    return { rows, hours: heatmap.hours, max };
  }, [heatmap]);

  if (!model) return <div className="empty">No data in this window</div>;

  return (
    <>
      <div className="heat" style={{ ['--cols' as string]: model.hours.length }}>
        <div className="hrow head">
          <span className="hl" />
          {model.hours.map((hour, i) => (
            <span key={hour} className="hc">
              {i % 3 === 0 ? fmtHour(hour).slice(0, 2) : ''}
            </span>
          ))}
        </div>
        {model.rows.map(([junctionId, row]) => (
          <div
            key={junctionId}
            className={`hrow${junctionId === selectedJunctionId ? ' focus' : ''}`}
            role="button"
            tabIndex={0}
            aria-pressed={junctionId === selectedJunctionId}
            onClick={() => onFocus(junctionId === selectedJunctionId ? '' : junctionId)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onFocus(junctionId === selectedJunctionId ? '' : junctionId);
              }
            }}
          >
            <span className="hl">
              <b>{row.code}</b> {row.name}
            </span>
            {model.hours.map((hour) => {
              const value = row.cells.get(hour);
              return (
                <span
                  key={hour}
                  className="hc"
                  title={`${row.code} · ${fmtDay(hour)} ${fmtHour(hour)} · ${
                    value === undefined ? 'no data' : `${value.toFixed(1)} veh`
                  }`}
                  style={{
                    background:
                      value === undefined ? 'var(--surface-2)' : heatColour(value, model.max),
                  }}
                />
              );
            })}
          </div>
        ))}
      </div>
      <div className="heat-legend">
        <span className="lbl">Avg queue</span>
        <span>0</span>
        <i className="grad" />
        <span>{model.max.toFixed(0)}+</span>
        <span className="sp" />
        <span className="faint">Grey = no data (backend restart)</span>
      </div>
    </>
  );
}
