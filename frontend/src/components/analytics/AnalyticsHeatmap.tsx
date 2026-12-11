'use client';

import { useMemo } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { NETWORK_TIME_ZONE } from '@/lib/format';
import type { ApiAnalyticsHeatmap } from '@/lib/api/types';

/** Mint → amber → pink, the same scale the legend draws. */
function heatColour(value: number, max: number): string {
  const t = Math.min(1, value / max);
  return t < 0.5
    ? `color-mix(in srgb, #3fcfb6 ${100 - t * 200}%, #f2c14b)`
    : `color-mix(in srgb, #f2c14b ${200 - t * 200}%, #e2588f)`;
}

const DAY = { timeZone: NETWORK_TIME_ZONE, day: '2-digit', month: 'short' } as const;
const CLOCK = {
  timeZone: NETWORK_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
} as const;
const ONE_DP = { minimumFractionDigits: 1, maximumFractionDigits: 1 } as const;

/** The hour of an instant in the network's own time, as a number: the header
 * of a heatmap column is a figure, not a clock reading. */
function networkHour(iso: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: NETWORK_TIME_ZONE,
    hour: '2-digit',
    hour12: false,
  }).formatToParts(new Date(iso));
  return Number(parts.find((part) => part.type === 'hour')?.value ?? 0);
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
  const t = useTranslations('analytics');
  const format = useFormatter();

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

  if (!model) return <div className="empty">{t('emptyWindow')}</div>;

  return (
    <>
      <div className="heat" style={{ ['--cols' as string]: model.hours.length }}>
        <div className="hrow head">
          <span className="hl" />
          {model.hours.map((hour, i) => (
            <span key={hour} className="hc">
              {i % 3 === 0 ? format.number(networkHour(hour)) : ''}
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
              const when = {
                code: row.code,
                day: format.dateTime(new Date(hour), DAY),
                time: format.dateTime(new Date(hour), CLOCK),
              };
              return (
                <span
                  key={hour}
                  className="hc"
                  title={
                    value === undefined
                      ? t('heatmap.cellNoData', when)
                      : t('heatmap.cellValue', {
                          ...when,
                          value: format.number(value, ONE_DP),
                          unit: t('units.veh'),
                        })
                  }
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
        <span className="lbl">{t('heatmap.legendLabel')}</span>
        <span>{format.number(0)}</span>
        <i className="grad" />
        <span>
          {t('heatmap.legendMax', {
            value: format.number(model.max, { maximumFractionDigits: 0 }),
          })}
        </span>
        <span className="sp" />
        <span className="faint">{t('heatmap.legendNote')}</span>
      </div>
    </>
  );
}
