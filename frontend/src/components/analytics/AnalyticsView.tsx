'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import type { ApiAiDecision, ApiDemandRow, ApiJunction, ApiModePerformance } from '@/lib/api/types';
import type { AnalyticsWindow } from '@/lib/api/types';

const WINDOWS: AnalyticsWindow[] = ['15m', '1h', '24h', '7d'];

export function AnalyticsView() {
  const t = useTranslations('analytics');
  const { api, status } = useSession();
  const [window, setWindow] = useState<AnalyticsWindow>('1h');
  const [junctionId, setJunctionId] = useState<string>('');
  const [junctions, setJunctions] = useState<ApiJunction[]>([]);
  const [modes, setModes] = useState<ApiModePerformance[]>([]);
  const [demand, setDemand] = useState<ApiDemandRow[]>([]);
  const [decisions, setDecisions] = useState<ApiAiDecision[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (status !== 'ready') return;
    api
      .getJunctions()
      .then(setJunctions)
      .catch(() => setJunctions([]));
  }, [api, status]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [modeRows, demandRows] = await Promise.all([
        api.getModePerformance(window, junctionId || undefined),
        api.getDemandThroughput(window),
      ]);
      setModes(modeRows);
      setDemand(demandRows);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : null);
    } finally {
      setLoading(false);
    }
  }, [api, window, junctionId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (status !== 'ready') return;
    // The AI decision log is junction-scoped, so it needs a junction selected.
    if (!junctionId) {
      setDecisions([]);
      return;
    }
    api
      .getAiDecisions(junctionId, 8)
      .then(setDecisions)
      .catch(() => setDecisions([]));
  }, [api, junctionId, status]);

  const totalServed = modes.reduce((sum, m) => sum + m.served, 0);
  const totalSamples = modes.reduce((sum, m) => sum + m.samples, 0);
  const best = modes[0];

  return (
    <div className="h-full overflow-y-auto px-8 py-10">
      <div className="lbl">{t('title')}</div>
      <h1 className="mt-2 text-3xl font-light tracking-[-0.02em]">{t('heading')}</h1>

      <div className="mt-8 flex flex-wrap items-center gap-6">
        <div className="flex items-center gap-4">
          {WINDOWS.map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => setWindow(w)}
              className={`text-[13px] transition-colors ${
                window === w ? 'text-fg' : 'text-faint hover:text-fg'
              }`}
            >
              {w}
            </button>
          ))}
        </div>
        <select
          value={junctionId}
          onChange={(e) => setJunctionId(e.target.value)}
          aria-label={t('junction')}
          className="h-8 border-b border-hair2 bg-transparent text-[13px] outline-none focus:border-accent"
        >
          <option value="" className="bg-bg">
            {t('allSites')}
          </option>
          {junctions.map((j) => (
            <option key={j.id} value={j.id} className="bg-bg">
              {j.code} · {j.name}
            </option>
          ))}
        </select>
      </div>

      {error && (
        <p role="alert" className="mt-6 text-[13px] text-fault">
          {error}
        </p>
      )}
      {loading && <p className="mt-6 text-[13px] text-faint">{t('loading')}</p>}

      <div className="mt-10 grid gap-8 md:grid-cols-3">
        <div>
          <div className="numeral text-[36px]">{totalServed}</div>
          <div className="lbl mt-1">{t('served')}</div>
        </div>
        <div>
          <div className="numeral text-[36px]">{totalSamples}</div>
          <div className="lbl mt-1">{t('samples')}</div>
        </div>
        <div>
          <div className="numeral text-[36px]">{best ? best.avg_wait.toFixed(1) : '—'}s</div>
          <div className="lbl mt-1">
            {t('avgWait')} {best ? `· ${best.mode}` : ''}
          </div>
        </div>
      </div>

      <section className="mt-12">
        <div className="lbl mb-3">{t('modeComparison')}</div>
        <div className="border-t border-hair">
          <div className="grid grid-cols-12 gap-4 border-b border-hair py-2">
            <span className="lbl col-span-3">{t('mode')}</span>
            <span className="lbl col-span-2">{t('avgWait')}</span>
            <span className="lbl col-span-2">{t('p95Queue')}</span>
            <span className="lbl col-span-1">{t('peakQueue')}</span>
            <span className="lbl col-span-2">{t('served')}</span>
            <span className="lbl col-span-2">{t('observed')}</span>
          </div>
          {modes.length === 0 && !loading && (
            <p className="py-8 text-[13px] text-faint">{t('noData')}</p>
          )}
          {modes.map((row) => {
            // A mode seen for a few minutes cannot be ranked against one seen
            // for hours, so a thin sample is never called the winner.
            const thin = row.samples < Math.max(...modes.map((m) => m.samples)) / 4;
            return (
              <div key={row.mode} className="grid grid-cols-12 gap-4 border-b border-hair py-3">
                <div className="col-span-3 flex items-center gap-2">
                  <span className="text-[13.5px]">{row.mode}</span>
                  {thin && <span className="lbl text-warn">{t('thinSample')}</span>}
                </div>
                <span className="numeral col-span-2 text-[17px]">{row.avg_wait.toFixed(1)}s</span>
                <span className="numeral col-span-2 text-[17px]">{row.p95_queue.toFixed(1)}</span>
                <span className="numeral col-span-1 text-[17px]">{row.peak_queue}</span>
                <span className="numeral col-span-2 text-[17px]">{row.served}</span>
                <span className="mono col-span-2 text-[11.5px] text-faint">
                  {row.samples} · {row.firstSeen.slice(11, 16)}–{row.lastSeen.slice(11, 16)}
                </span>
              </div>
            );
          })}
        </div>
      </section>

      <section className="mt-12">
        <div className="lbl mb-3">{t('demand')}</div>
        <div className="border-t border-hair">
          {demand.slice(0, 10).map((row) => (
            <div
              key={row.junction_id}
              className="grid grid-cols-12 gap-4 border-b border-hair py-2.5"
            >
              <span className="mono col-span-4 text-[12px] text-muted">{row.junction_id}</span>
              <span className="numeral col-span-4 text-[16px]">{row.served}</span>
              <span className="numeral col-span-4 text-[16px]">{row.avg_queue.toFixed(1)}</span>
            </div>
          ))}
          {demand.length === 0 && !loading && (
            <p className="py-8 text-[13px] text-faint">{t('noData')}</p>
          )}
        </div>
      </section>

      {junctionId && (
        <section className="mt-12">
          <div className="lbl mb-3">{t('aiDecisions')}</div>
          <div className="border-t border-hair">
            {decisions.length === 0 && <p className="py-8 text-[13px] text-faint">{t('noData')}</p>}
            {decisions.map((d) => (
              <div key={d.id} className="border-b border-hair py-3">
                <div className="flex items-center justify-between">
                  <span className="lbl">{d.accepted ? 'applied' : 'rejected'}</span>
                  <span className="mono text-[11px] text-faint">
                    {new Date(d.decided_at).toISOString().slice(11, 19)} · ${d.cost_usd}
                  </span>
                </div>
                {d.reasoning && (
                  <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{d.reasoning}</p>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
