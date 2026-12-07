'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import type { ApiAuditEntry } from '@/lib/api/types';

const PAGE = 50;

function summarise(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value !== 'object') return String(value);
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return '—';
  return entries.map(([key, val]) => `${key}=${JSON.stringify(val)}`).join(' ');
}

export function AuditLogView() {
  const t = useTranslations('admin');
  const tc = useTranslations('common');
  const { api } = useSession();
  const [entries, setEntries] = useState<ApiAuditEntry[]>([]);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(
    async (nextOffset: number) => {
      setLoading(true);
      try {
        setEntries(await api.getAudit(PAGE, nextOffset));
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : tc('noResults'));
      } finally {
        setLoading(false);
      }
    },
    [api, tc]
  );

  useEffect(() => {
    void load(offset);
  }, [load, offset]);

  return (
    <div className="h-full overflow-y-auto px-8 py-10">
      <div className="lbl">{t('title')}</div>
      <h1 className="mt-2 text-3xl font-light tracking-[-0.02em]">{t('auditLog')}</h1>

      {error && (
        <p role="alert" className="mt-6 text-[13px] text-fault">
          {error}
        </p>
      )}

      <div className="mt-10 border-t border-hair">
        <div className="grid grid-cols-12 gap-4 border-b border-hair py-2">
          <span className="lbl col-span-2">{t('when')}</span>
          <span className="lbl col-span-2">{t('actor')}</span>
          <span className="lbl col-span-2">{t('junction')}</span>
          <span className="lbl col-span-2">{t('action')}</span>
          <span className="lbl col-span-4">{t('change')}</span>
        </div>

        {loading && <div className="py-8 text-[13px] text-faint">{tc('loading')}</div>}
        {!loading && entries.length === 0 && (
          <div className="py-8 text-[13px] text-faint">{tc('noResults')}</div>
        )}

        {entries.map((entry) => (
          <div key={entry.id} className="grid grid-cols-12 gap-4 border-b border-hair py-3">
            <span className="mono col-span-2 text-[11.5px] text-faint">
              {new Date(entry.created_at).toISOString().slice(11, 19)}
            </span>
            <span className="col-span-2 truncate text-[13px]">
              {entry.actor_username ?? '—'}
              <span className="ml-2 text-[11px] text-faint">{entry.actor_role ?? ''}</span>
            </span>
            <span className="mono col-span-2 text-[12px] text-muted">
              {entry.junction_id ?? '—'}
            </span>
            <span className="mono col-span-2 text-[12px]">{entry.action}</span>
            <span className="mono col-span-4 truncate text-[11.5px] text-muted">
              {entry.before ? `${summarise(entry.before)} → ` : ''}
              {summarise(entry.after)}
            </span>
          </div>
        ))}
      </div>

      <div className="mt-6 flex items-center gap-4">
        <button
          type="button"
          disabled={offset === 0}
          onClick={() => setOffset((prev) => Math.max(0, prev - PAGE))}
          className="text-[12.5px] text-muted transition-colors hover:text-fg disabled:opacity-30"
        >
          {t('previous')}
        </button>
        <button
          type="button"
          disabled={entries.length < PAGE}
          onClick={() => setOffset((prev) => prev + PAGE)}
          className="text-[12.5px] text-muted transition-colors hover:text-fg disabled:opacity-30"
        >
          {t('next')}
        </button>
      </div>
    </div>
  );
}
