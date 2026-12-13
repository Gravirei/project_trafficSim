'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import type { ApiTimingOverviewRow } from '@/lib/api/types';
import { fmtDay } from '@/lib/format';
import { CycleStrip } from './CycleStrip';
import { PlanGlyph } from './PlanGlyph';

/** A change this recent reads as "changed today" on a card. */
const DAY_MS = 24 * 3_600_000;

/** The junction's page, with the editor opened when the reader may edit it. */
export function timingHref(row: ApiTimingOverviewRow): string {
  return `/app/timing/${row.code}${row.canEdit ? '?edit=1' : ''}`;
}

/** What brings a card forward: a phase near capacity, the AI asking, an unread change. */
export function needsAttention(row: ApiTimingOverviewRow): boolean {
  return row.flags.nearCapacity || row.flags.aiRequest || row.flags.changedBy !== null;
}

function Flags({ row, now }: { row: ApiTimingOverviewRow; now: number }) {
  const t = useTranslations('timing.list');
  const tTiming = useTranslations('timing');
  const flags: ReactNode[] = [];

  if (row.flags.nearCapacity) {
    flags.push(
      <span className="tp-flag tp-hot" key="hot">
        {row.busiest.load >= 1 ? t('flagOver') : t('flagNear')}
      </span>
    );
  }
  if (row.flags.aiRequest) {
    flags.push(
      <span className="tp-flag tp-ai" key="ai">
        {t('flagAi')}
      </span>
    );
  }
  if (row.flags.changedBy) {
    flags.push(
      <span className="tp-flag tp-ch" key="by">
        {t('flagChangedBy', { name: row.flags.changedBy.name })}
      </span>
    );
  } else if (row.flags.changedAt && now - new Date(row.flags.changedAt).getTime() < DAY_MS) {
    flags.push(
      <span className="tp-flag tp-ch" key="today">
        {t('flagChangedToday')}
      </span>
    );
  }

  if (flags.length > 0) return <>{flags}</>;
  return (
    <span className="tp-hint">
      {t('phasesCount', { count: row.phases.length })}
      {row.updatedAt ? (
        <span className="tp-saved">{tTiming('plan.saved', { when: fmtDay(row.updatedAt) })}</span>
      ) : null}
    </span>
  );
}

function ModeTag({ mode }: { mode: string }) {
  const tDesk = useTranslations('desk');
  return <span className={`tp-mchip tp-${mode}`}>{tDesk(`mode.${mode}`)}</span>;
}

export function TimingCard({ row, now }: { row: ApiTimingOverviewRow; now: number }) {
  const t = useTranslations('timing.list');
  const tTiming = useTranslations('timing');
  const format = useFormatter();
  const busiest = row.busiest.load;

  return (
    <Link
      className={`tp-card${needsAttention(row) ? ' tp-att' : ''}`}
      href={timingHref(row)}
      aria-label={t('cardLabel', { code: row.code, name: row.name })}
    >
      <div className="tp-top">
        <span className="tp-code">{row.code}</span>
        <ModeTag mode={row.mode} />
      </div>
      <div className="tp-name">{row.name}</div>
      <div className="tp-mid">
        <PlanGlyph row={row} />
        <div className="tp-nums">
          <div>
            <b>
              {Math.round(row.cycle)}
              <small>{tTiming('unitSeconds')}</small>
            </b>
            <span>{t('cycle')}</span>
          </div>
          <div>
            <b
              style={{
                color: busiest >= 1 ? 'var(--hot-ink)' : busiest >= 0.9 ? '#d9a21b' : undefined,
              }}
            >
              {format.number(busiest, { style: 'percent' })}
            </b>
            <span>{t('busiest', { phase: tTiming('phase', { phase: row.busiest.idx + 1 }) })}</span>
          </div>
          <div>
            <b>
              {row.estWait === null ? t('waitOver') : row.estWait}
              {row.estWait === null ? null : <small>{tTiming('unitSeconds')}</small>}
            </b>
            <span>{t('estWait')}</span>
          </div>
        </div>
      </div>
      <CycleStrip row={row} />
      <div className="tp-foot">
        <span className="tp-flags">
          <Flags row={row} now={now} />
        </span>
        <span className="tp-go">{row.canEdit ? t('edit') : t('view')}</span>
      </div>
    </Link>
  );
}

export function TimingRow({ row, now }: { row: ApiTimingOverviewRow; now: number }) {
  const t = useTranslations('timing.list');
  const tTiming = useTranslations('timing');

  return (
    <Link
      className="tp-row"
      href={timingHref(row)}
      aria-label={t('cardLabel', { code: row.code, name: row.name })}
    >
      <span className="tp-code">{row.code}</span>
      <span className="tp-cn">
        {row.name}
        <span className="tp-zone">{row.zone}</span>
      </span>
      <ModeTag mode={row.mode} />
      <CycleStrip row={row} />
      <span className="tp-num">
        {Math.round(row.cycle)}
        <small>{tTiming('unitSeconds')}</small>
      </span>
      <span className="tp-flags">
        <Flags row={row} now={now} />
      </span>
      <span className="tp-go">{row.canEdit ? t('edit') : t('view')}</span>
    </Link>
  );
}
