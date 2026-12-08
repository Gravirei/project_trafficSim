'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import type { ApiExperiment, ApiExperimentMode, ApiJunction } from '@/lib/api/types';

const MODES: ApiExperimentMode[] = ['fixed', 'actuated', 'ai'];
const DEFAULT_DEMAND = [40, 35, 45, 30];

export function ExperimentView() {
  const t = useTranslations('analytics');
  const { api, status } = useSession();
  const [junctions, setJunctions] = useState<ApiJunction[]>([]);
  const [experiments, setExperiments] = useState<ApiExperiment[]>([]);
  const [selected, setSelected] = useState<ApiExperiment | null>(null);
  const [junctionId, setJunctionId] = useState('');
  const [name, setName] = useState('');
  const [modes, setModes] = useState<ApiExperimentMode[]>(['fixed', 'actuated']);
  const [durationS, setDurationS] = useState(600);
  const [demand, setDemand] = useState<number[]>(DEFAULT_DEMAND);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (status !== 'ready') return;
    api
      .getJunctions()
      .then(setJunctions)
      .catch(() => setJunctions([]));
  }, [api, status]);

  const load = useCallback(async () => {
    try {
      const rows = await api.listExperiments();
      const full = await Promise.all(rows.slice(0, 10).map((r) => api.getExperiment(r.id)));
      setExperiments(full);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : null);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  async function run() {
    setBusy(true);
    try {
      const created = await api.createExperiment({
        junctionId,
        name,
        modes,
        durationS,
        demand,
      });
      setSelected(created);
      setName('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : null);
    } finally {
      setBusy(false);
    }
  }

  const legCount = junctions.find((j) => j.id === junctionId)?.legs ?? 4;

  return (
    <div className="h-full overflow-y-auto px-8 py-10">
      <div className="lbl">{t('title')}</div>
      <h1 className="mt-2 text-3xl font-light tracking-[-0.02em]">{t('experiments')}</h1>

      {error && (
        <p role="alert" className="mt-6 text-[13px] text-fault">
          {error}
        </p>
      )}

      <section className="mt-10">
        <div className="lbl mb-4">{t('newExperiment')}</div>
        <div className="grid gap-5 md:grid-cols-2">
          <div>
            <label htmlFor="junction" className="lbl block">
              {t('junction')}
            </label>
            <select
              id="junction"
              value={junctionId}
              onChange={(e) => setJunctionId(e.target.value)}
              className="mt-2 h-9 w-full border-b border-hair2 bg-transparent text-[13.5px] outline-none focus:border-accent"
            >
              <option value="" className="bg-bg">
                —
              </option>
              {junctions.map((j) => (
                <option key={j.id} value={j.id} className="bg-bg">
                  {j.code} · {j.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="name" className="lbl block">
              {t('name')}
            </label>
            <input
              id="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-2 h-9 w-full border-b border-hair2 bg-transparent text-[13.5px] outline-none focus:border-accent"
            />
          </div>

          <div>
            <span className="lbl block">{t('modes')}</span>
            <div className="mt-3 flex gap-5">
              {MODES.map((m) => (
                <label key={m} className="flex items-center gap-2 text-[13px] text-muted">
                  <input
                    type="checkbox"
                    checked={modes.includes(m)}
                    onChange={() =>
                      setModes((prev) =>
                        prev.includes(m) ? prev.filter((x) => x !== m) : [...prev, m]
                      )
                    }
                    className="accent-[var(--accent)]"
                  />
                  {m}
                </label>
              ))}
            </div>
          </div>

          <div>
            <label htmlFor="duration" className="lbl block">
              {t('duration')}
            </label>
            <input
              id="duration"
              type="number"
              min={60}
              max={7200}
              value={durationS}
              onChange={(e) => setDurationS(Number(e.target.value))}
              className="mt-2 h-9 w-full border-b border-hair2 bg-transparent text-[13.5px] outline-none focus:border-accent"
            />
          </div>

          <div className="md:col-span-2">
            <span className="lbl block">{t('demandPerApproach')}</span>
            <div className="mt-3 flex flex-wrap gap-4">
              {Array.from({ length: legCount }).map((_, i) => (
                <input
                  key={i}
                  type="number"
                  min={0}
                  max={120}
                  value={demand[i] ?? 40}
                  onChange={(e) => {
                    const next = [...demand];
                    next[i] = Number(e.target.value);
                    setDemand(next);
                  }}
                  aria-label={`${t('demandPerApproach')} ${i + 1}`}
                  className="h-9 w-20 border-b border-hair2 bg-transparent text-[13.5px] outline-none focus:border-accent"
                />
              ))}
            </div>
          </div>
        </div>

        <button
          type="button"
          disabled={busy || !junctionId || name.length < 3 || modes.length < 2}
          onClick={run}
          className="mt-6 h-9 rounded-md bg-accent-solid px-4 text-[13px] font-medium text-accent-on transition-opacity hover:opacity-90 disabled:opacity-35"
        >
          {busy ? t('running') : t('run')}
        </button>
      </section>

      {selected && (
        <section className="mt-12">
          <div className="lbl mb-3">
            {t('result')} · {selected.name}
          </div>
          <div className="border-t border-hair">
            <div className="grid grid-cols-12 gap-4 border-b border-hair py-2">
              <span className="lbl col-span-3">{t('mode')}</span>
              <span className="lbl col-span-3">{t('avgWait')}</span>
              <span className="lbl col-span-2">{t('p95Queue')}</span>
              <span className="lbl col-span-2">{t('peakQueue')}</span>
              <span className="lbl col-span-2">{t('throughput')}</span>
            </div>
            {selected.runs.map((r, i) => (
              <div key={r.id} className="grid grid-cols-12 gap-4 border-b border-hair py-3">
                <div className="col-span-3 flex items-center gap-2">
                  <span className="text-[13.5px]">{r.mode}</span>
                  {i === 0 && <span className="lbl text-accent">{t('winner')}</span>}
                </div>
                <span className="numeral col-span-3 text-[17px]">{r.avgWait.toFixed(1)}s</span>
                <span className="numeral col-span-2 text-[17px]">{r.p95Queue.toFixed(1)}</span>
                <span className="numeral col-span-2 text-[17px]">{r.peakQueue}</span>
                <span className="numeral col-span-2 text-[17px]">{r.throughput.toFixed(1)}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="mt-12">
        <div className="lbl mb-3">{t('experiments')}</div>
        <div className="border-t border-hair">
          {experiments.length === 0 && (
            <p className="py-8 text-[13px] text-faint">{t('noExperiments')}</p>
          )}
          {experiments.map((e) => (
            <button
              key={e.id}
              type="button"
              onClick={() => setSelected(e)}
              className="flex w-full items-center justify-between border-b border-hair py-3 text-left transition-colors hover:text-fg"
            >
              <span className="text-[13.5px] text-muted">{e.name}</span>
              <span className="lbl">{e.status}</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
