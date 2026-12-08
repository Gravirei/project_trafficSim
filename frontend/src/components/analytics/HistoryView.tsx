'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import type { ApiJunction } from '@/lib/api/types';

interface HistoryRow {
  id: number;
  junction_id: string;
  mode: string;
  recorded_at: string;
  sim_t: number;
  phase: number;
  interval: string;
  queue_max: number;
  wait_avg: number;
  served: number;
}

const PAGE = 50;

export function HistoryView() {
  const t = useTranslations('analytics');
  const { api, status } = useSession();
  const [junctions, setJunctions] = useState<ApiJunction[]>([]);
  const [junctionId, setJunctionId] = useState('');
  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [page, setPage] = useState(1);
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
      const res = await api.getHistory({
        junctionId: junctionId || undefined,
        limit: PAGE,
        page,
      });
      setRows(res.data as unknown as HistoryRow[]);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : null);
    }
  }, [api, junctionId, page]);

  useEffect(() => {
    void load();
  }, [load]);

  // The export applies the same filter as the table, so what you download is
  // what you were looking at.
  const exportUrl = `/api/history/export?limit=500&page=1${junctionId ? `&junction_id=${junctionId}` : ''}`;

  return (
    <div className="h-full overflow-y-auto px-8 py-10">
      <div className="lbl">{t('title')}</div>
      <h1 className="mt-2 text-3xl font-light tracking-[-0.02em]">{t('history')}</h1>

      <div className="mt-8 flex items-center gap-6">
        <select
          value={junctionId}
          onChange={(e) => {
            setJunctionId(e.target.value);
            setPage(1);
          }}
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

        <a
          href={`${process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001'}${exportUrl}`}
          className="text-[12.5px] text-muted transition-colors hover:text-fg"
        >
          {t('export')}
        </a>
      </div>

      {error && (
        <p role="alert" className="mt-6 text-[13px] text-fault">
          {error}
        </p>
      )}

      <div className="mt-8 border-t border-hair">
        <div className="grid grid-cols-12 gap-3 border-b border-hair py-2">
          <span className="lbl col-span-2">{t('recorded')}</span>
          <span className="lbl col-span-2">{t('junction')}</span>
          <span className="lbl col-span-2">{t('mode')}</span>
          <span className="lbl col-span-1">{t('phase')}</span>
          <span className="lbl col-span-2">{t('queue')}</span>
          <span className="lbl col-span-2">{t('wait')}</span>
          <span className="lbl col-span-1">{t('served')}</span>
        </div>

        {rows.length === 0 && <p className="py-8 text-[13px] text-faint">{t('noData')}</p>}

        {rows.map((row) => (
          <div key={row.id} className="grid grid-cols-12 gap-3 border-b border-hair py-2">
            <span className="mono col-span-2 text-[11.5px] text-faint">
              {new Date(row.recorded_at).toISOString().slice(11, 19)}
            </span>
            <span className="mono col-span-2 text-[12px] text-muted">{row.junction_id}</span>
            <span className="col-span-2 text-[12.5px] text-muted">{row.mode}</span>
            <span className="mono col-span-1 text-[12px]">
              {row.phase}
              {row.interval}
            </span>
            <span className="numeral col-span-2 text-[15px]">{row.queue_max}</span>
            <span className="numeral col-span-2 text-[15px]">
              {Number(row.wait_avg).toFixed(1)}s
            </span>
            <span className="numeral col-span-1 text-[15px]">{row.served}</span>
          </div>
        ))}
      </div>

      <div className="mt-6 flex items-center gap-4">
        <button
          type="button"
          disabled={page === 1}
          onClick={() => setPage((p) => Math.max(1, p - 1))}
          className="text-[12.5px] text-muted transition-colors hover:text-fg disabled:opacity-30"
        >
          {t('previous')}
        </button>
        <button
          type="button"
          disabled={rows.length < PAGE}
          onClick={() => setPage((p) => p + 1)}
          className="text-[12.5px] text-muted transition-colors hover:text-fg disabled:opacity-30"
        >
          {t('next')}
        </button>
        <span className="lbl">
          {rows.length} {t('rows')}
        </span>
      </div>
    </div>
  );
}
