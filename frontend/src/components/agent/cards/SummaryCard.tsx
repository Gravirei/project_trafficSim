'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import type { ApiSummary, ApiSummaryQuery } from '@/lib/api/types';
import { levelLabel, levelOf } from './levels';

/**
 * The summary card: the numbers for a period, straight from the database.
 *
 * Switching the period calls the summary endpoint and never the model, so the
 * figures on the card are the same ones the assistant was given.
 */

const PERIODS: Array<{ preset: ApiSummaryQuery['preset']; labelKey: string }> = [
  { preset: 'today', labelKey: 'summary.period.today' },
  { preset: '7d', labelKey: 'summary.period.sevenDays' },
  { preset: 'day', labelKey: 'summary.period.day' },
  { preset: 'month', labelKey: 'summary.period.month' },
];

/** The wait series as a line, with a gap where a period has no data. */
function Spark({ series }: { series: ApiSummary['series'] }) {
  const t = useTranslations('agent');
  const values = series.map((point) => point.wait);
  const known = values.filter((value): value is number => value !== null);
  if (known.length === 0) return null;
  const max = Math.max(...known, 1);
  const W = 460;
  const H = 54;
  const n = Math.max(values.length - 1, 1);
  let d = '';
  let started = false;
  values.forEach((value, index) => {
    if (value === null) {
      started = false;
      return;
    }
    const x = (index / n) * W;
    const y = H - 4 - (value / max) * (H - 10);
    d += `${started ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
    started = true;
  });
  return (
    <svg
      className="axc-spark"
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={t('summary.sparkLabel')}
    >
      <path d={d} fill="none" stroke="var(--mint-2)" strokeWidth={2.5} />
    </svg>
  );
}

export function SummaryCard({
  summary,
  onSummary,
  onToast,
}: {
  summary: ApiSummary;
  onSummary: (next: ApiSummary) => void;
  onToast: (message: string) => void;
}) {
  const { api } = useSession();
  const t = useTranslations('agent');
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState<'day' | 'range' | null>(null);
  const [date, setDate] = useState(summary.range.to);
  const [from, setFrom] = useState(summary.range.from);
  const [to, setTo] = useState(summary.range.to);
  const [error, setError] = useState<string | null>(null);

  const level = levelOf(0);

  const load = async (query: ApiSummaryQuery) => {
    setBusy(true);
    setError(null);
    try {
      onSummary(await api.getAiSummary(query));
      setPicking(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('error.period'));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    const lines = [
      t('summary.title', { range: summary.range.label }),
      ...summary.kpis.map(
        (kpi) => `${kpi.value} ${kpi.label}${kpi.delta ? ` (${kpi.delta})` : ''}`
      ),
      ...(summary.coverage.note ? [summary.coverage.note] : []),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      onToast(t('toast.copied'));
    } catch {
      onToast(t('toast.copyFailedShort'));
    }
  };

  return (
    <section className="axc-card" role="region" aria-labelledby="axc-summary-title">
      <div className="axc-ch">
        <span className={`risk ${level.className}`}>{levelLabel(t, 0)}</span>
        <b id="axc-summary-title">{t('summary.title', { range: summary.range.label })}</b>
      </div>

      <div className="axc-cb">
        <div className="axc-period" role="group" aria-label={t('summary.periodLabel')}>
          {PERIODS.map((period) => (
            <button
              key={period.preset}
              type="button"
              aria-pressed={summary.preset === period.preset && picking === null}
              disabled={busy}
              onClick={() => {
                if (period.preset === 'day') setPicking('day');
                else void load({ preset: period.preset });
              }}
            >
              {t(period.labelKey)}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={summary.preset === 'range'}
            disabled={busy}
            onClick={() => setPicking('range')}
          >
            {t('summary.pickDates')}
          </button>
        </div>

        {picking === 'day' && (
          <label className="axc-typed">
            <span>{t('summary.whichDay')}</span>
            <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
          </label>
        )}
        {picking === 'range' && (
          <div style={{ display: 'grid', gap: 8 }}>
            <label className="axc-typed">
              <span>{t('summary.from')}</span>
              <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
            </label>
            <label className="axc-typed">
              <span>{t('summary.to')}</span>
              <input type="date" value={to} onChange={(event) => setTo(event.target.value)} />
            </label>
          </div>
        )}
        {picking && (
          <div>
            <button
              type="button"
              className="btn solid"
              disabled={busy}
              onClick={() =>
                void load(
                  picking === 'day' ? { preset: 'day', date } : { preset: 'range', from, to }
                )
              }
            >
              {t('summary.show')}
            </button>
          </div>
        )}

        {summary.coverage.note && <div className="axc-note">{summary.coverage.note}</div>}

        <div className="axc-kp">
          {summary.kpis.map((kpi) => (
            <div key={kpi.label}>
              <b>{kpi.value}</b>
              <span>{kpi.label}</span>
              {kpi.delta && <em className={kpi.tone}>{kpi.delta}</em>}
            </div>
          ))}
        </div>

        <div>
          <div className="axc-hint">{t('summary.avgWait')}</div>
          <Spark series={summary.series} />
        </div>

        {error && (
          <div className="axc-error" role="alert">
            {error}
          </div>
        )}

        <div className="axc-hint">{t('summary.sourceNote')}</div>
      </div>

      <div className="axc-cf">
        <Link
          className="btn ghost"
          href={`/app/analytics?range=${summary.preset === 'today' ? '24h' : '7d'}`}
        >
          {t('summary.openAnalytics')}
        </Link>
        <Link className="btn ghost" href="/app/history">
          {t('summary.openHistory')}
        </Link>
        <span className="sp" />
        <button type="button" className="btn ghost" onClick={() => void copy()}>
          {t('card.copy')}
        </button>
      </div>
    </section>
  );
}
