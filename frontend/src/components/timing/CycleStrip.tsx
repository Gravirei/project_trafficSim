'use client';

import { Fragment } from 'react';
import { useTranslations } from 'next-intl';
import type { ApiTimingOverviewRow } from '@/lib/api/types';
import { phaseLabel } from '@/lib/junction/phaseLabel';
import { loadColor } from './PlanGlyph';

/**
 * The fixed cycle as one bar: a block per phase green, as wide as its seconds
 * and coloured by its load, with the clearance between as a thin gap.
 */
export function CycleStrip({ row }: { row: ApiTimingOverviewRow }) {
  const t = useTranslations('timing');
  const tJunction = useTranslations('junction');

  return (
    <div className="tp-strip" title={t('list.stripTitle', { seconds: row.cycle })}>
      {row.phases.map((phase) => {
        const label = t('phase', { phase: phase.idx + 1 });
        const name = phaseLabel(
          phase,
          row.legs.map((leg) => leg.name),
          tJunction
        );
        return (
          <Fragment key={phase.idx}>
            <i
              className="tp-sg"
              style={{ flex: phase.green, background: loadColor(phase.load) }}
              title={t('list.segmentTitle', {
                phase: label,
                name,
                seconds: phase.green,
                load: Math.round(phase.load * 100),
              })}
            >
              <span>{label}</span>
            </i>
            <i className="tp-sc" style={{ flex: row.yellow + row.allred }} />
          </Fragment>
        );
      })}
    </div>
  );
}
