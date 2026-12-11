'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useSession } from '@/components/auth/SessionProvider';
import type { ApiSummary, ApiSummaryQuery } from '@/lib/api/types';
import { levelOf } from './levels';

/**
 * The summary card: the numbers for a period, straight from the database.
 *
 * Switching the period calls the summary endpoint and never the model, so the
 * figures on the card are the same ones the assistant was given.
 */

const PERIODS: Array<{ key: ApiSummaryQuery['preset']; label: string }> = [
  { key: 'today', label: 'Today' },
  { key: '7d', label: '7 days' },
  { key: 'day', label: 'A day' },
  { key: 'month', label: 'This month' },
];

/** The wait series as a line, with a gap where a period has no data. */
function Spark({ series }: { series: ApiSummary['series'] }) {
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
      aria-label="Average wait over the period"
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
      setError(err instanceof Error ? err.message : 'That period could not be read.');
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    const lines = [
      `Summary · ${summary.range.label}`,
      ...summary.kpis.map(
        (kpi) => `${kpi.value} ${kpi.label}${kpi.delta ? ` (${kpi.delta})` : ''}`
      ),
      ...(summary.coverage.note ? [summary.coverage.note] : []),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      onToast('Copied');
    } catch {
      onToast('Copy failed');
    }
  };

  return (
    <section className="axc-card" role="region" aria-labelledby="axc-summary-title">
      <div className="axc-ch">
        <span className={`risk ${level.className}`}>{level.label}</span>
        <b id="axc-summary-title">Summary · {summary.range.label}</b>
      </div>

      <div className="axc-cb">
        <div className="axc-period" role="group" aria-label="Period">
          {PERIODS.map((period) => (
            <button
              key={period.key}
              type="button"
              aria-pressed={summary.preset === period.key && picking === null}
              disabled={busy}
              onClick={() => {
                if (period.key === 'day') setPicking('day');
                else void load({ preset: period.key });
              }}
            >
              {period.label}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={summary.preset === 'range'}
            disabled={busy}
            onClick={() => setPicking('range')}
          >
            Pick dates…
          </button>
        </div>

        {picking === 'day' && (
          <label className="axc-typed">
            <span>Which day</span>
            <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
          </label>
        )}
        {picking === 'range' && (
          <div style={{ display: 'grid', gap: 8 }}>
            <label className="axc-typed">
              <span>From</span>
              <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
            </label>
            <label className="axc-typed">
              <span>To</span>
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
              Show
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
          <div className="axc-hint">Average wait</div>
          <Spark series={summary.series} />
        </div>

        {error && (
          <div className="axc-error" role="alert">
            {error}
          </div>
        )}

        <div className="axc-hint">
          The numbers come from the database; the AI only writes the sentences.
        </div>
      </div>

      <div className="axc-cf">
        <Link
          className="btn ghost"
          href={`/app/analytics?range=${summary.preset === 'today' ? '24h' : '7d'}`}
        >
          Open in Analytics
        </Link>
        <Link className="btn ghost" href="/app/history">
          Open History
        </Link>
        <span className="sp" />
        <button type="button" className="btn ghost" onClick={() => void copy()}>
          Copy
        </button>
      </div>
    </section>
  );
}
