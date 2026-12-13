'use client';

import type { ApiTimingOverviewRow } from '@/lib/api/types';

/** Under 90% the road is calm, 90–100% amber, past capacity pink. */
export function loadColor(load: number): string {
  return load >= 1 ? 'var(--pink-2)' : load >= 0.9 ? '#f2c14b' : 'var(--mint-2)';
}

/**
 * The junction drawn small: its roads at the angles they really leave at, each
 * one's outer part coloured by the busiest phase that serves it.
 */
export function PlanGlyph({ row }: { row: ApiTimingOverviewRow }) {
  const loadOf = (leg: number): number =>
    row.phases.reduce(
      (worst, phase) => (phase.legs.includes(leg) ? Math.max(worst, phase.load) : worst),
      0
    );

  return (
    <svg className="tp-glyph" viewBox="0 0 80 80" aria-hidden="true">
      <circle cx="40" cy="40" r="38" className="tp-gbg" />
      {row.legs.map((leg, idx) => {
        const angle = (leg.angle * Math.PI) / 180;
        const x = 40 + Math.sin(angle) * 34;
        const y = 40 - Math.cos(angle) * 34;
        return (
          <g key={idx}>
            <line
              x1="40"
              y1="40"
              x2={x}
              y2={y}
              className="tp-gr"
              strokeWidth={row.lanes === 2 ? 11 : 8}
            />
            <line
              x1={40 + Math.sin(angle) * 13}
              y1={40 - Math.cos(angle) * 13}
              x2={x}
              y2={y}
              stroke={loadColor(loadOf(idx))}
              strokeWidth="3"
              strokeLinecap="square"
            />
          </g>
        );
      })}
      <circle cx="40" cy="40" r={row.lanes === 2 ? 9 : 7} className="tp-gr" />
    </svg>
  );
}
