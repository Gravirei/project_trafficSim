'use client';

import { Fragment } from 'react';
import { useTranslations } from 'next-intl';
import type { ApiTimingOverviewRow } from '@/lib/api/types';
import { loadColor } from './PlanGlyph';

/**
 * The fixed cycle as one bar: a block per phase green, as wide as its seconds
 * and coloured by its load, with the clearance between as a thin gap.
 */
export function CycleStrip({ row }: { row: ApiTimingOverviewRow }) {
  const t = useTranslations('timing');

  return (
    <div className="tp-strip" title={t('list.stripTitle', { seconds: row.cycle })}>
      {row.phases.map((phase) => {
        const label = t('phase', { phase: phase.idx + 1 });
        return (
          <Fragment key={phase.idx}>
            <i
              className="tp-sg"
              style={{ flex: phase.green, background: loadColor(phase.load) }}
              title={t('list.segmentTitle', {
                phase: label,
                name: phase.name,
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
