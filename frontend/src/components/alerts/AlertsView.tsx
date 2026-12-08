'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import type { ApiAlert, ApiAlertState } from '@/lib/api/types';

const VIEWS: Array<{ key: ApiAlertState | 'all'; label: string }> = [
  { key: 'open', label: 'open' },
  { key: 'acknowledged', label: 'acknowledged' },
  { key: 'resolved', label: 'resolved' },
  { key: 'all', label: 'all' },
];

function severityColour(severity: ApiAlert['severity']): string {
  if (severity === 'critical') return 'var(--fault)';
  if (severity === 'warning') return 'var(--warn)';
  return 'var(--accent)';
}

export function AlertsView() {
  const t = useTranslations('alerts');
  const { api } = useSession();
  const [view, setView] = useState<ApiAlertState | 'all'>('open');
  const [alerts, setAlerts] = useState<ApiAlert[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setAlerts(await api.getAlerts(view === 'all' ? undefined : view));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : null);
    }
  }, [api, view]);

  useEffect(() => {
    void load();
  }, [load]);

  async function acknowledge(alert: ApiAlert) {
    const note = notes[alert.id] ?? '';
    if (alert.severity === 'critical' && !note.trim()) {
      setError(t('noteRequired'));
      return;
    }
    setBusy(alert.id);
    try {
      await api.acknowledgeAlert(alert.id, note.trim() || null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : null);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="h-full overflow-y-auto px-8 py-10">
      <div className="lbl">{t('title')}</div>
      <h1 className="mt-2 text-3xl font-light tracking-[-0.02em]">{t('heading')}</h1>

      <div className="mt-8 flex gap-6">
        {VIEWS.map((v) => (
          <button
            key={v.key}
            type="button"
            onClick={() => setView(v.key)}
            className={`text-[13px] transition-colors ${
              view === v.key ? 'text-fg' : 'text-faint hover:text-fg'
            }`}
          >
            {t(v.label)}
          </button>
        ))}
      </div>

      {error && (
        <p role="alert" className="mt-6 text-[13px] text-fault">
          {error}
        </p>
      )}

      <div className="mt-8 border-t border-hair">
        {alerts.length === 0 && <p className="py-10 text-[13px] text-faint">{t('noAlerts')}</p>}

        {alerts.map((alert) => (
          <div key={alert.id} className="grid gap-4 border-b border-hair py-5 md:grid-cols-12">
            <div className="md:col-span-1">
              <span
                className="dot mt-1.5 block"
                style={{ background: severityColour(alert.severity) }}
              />
            </div>
            <div className="md:col-span-7">
              <div className="text-[14px]">{alert.title}</div>
              {alert.detail && (
                <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{alert.detail}</p>
              )}
              <div className="mt-2 flex items-center gap-4">
                <span className="lbl">{alert.rule}</span>
                <span className="mono text-[11px] text-faint">
                  {new Date(alert.opened_at).toISOString().slice(11, 19)}
                </span>
              </div>
              {alert.ack_note && <p className="mt-2 text-[12.5px] text-muted">{alert.ack_note}</p>}
              {alert.acknowledged_by !== null && (
                <p className="mt-1 text-[11.5px] text-faint">
                  {t('acknowledgedBy')} #{alert.acknowledged_by}
                </p>
              )}
            </div>
            <div className="md:col-span-4">
              {alert.state === 'open' && (
                <div className="flex flex-col gap-2">
                  <input
                    value={notes[alert.id] ?? ''}
                    onChange={(e) => setNotes((prev) => ({ ...prev, [alert.id]: e.target.value }))}
                    placeholder={t('notePlaceholder')}
                    aria-label={t('note')}
                    className="h-8 border-b border-hair2 bg-transparent text-[13px] outline-none focus:border-accent"
                  />
                  <button
                    type="button"
                    disabled={busy === alert.id}
                    onClick={() => acknowledge(alert)}
                    className="self-start text-[12.5px] text-muted transition-colors hover:text-fg disabled:opacity-35"
                  >
                    {t('acknowledge')}
                  </button>
                </div>
              )}
              {alert.state !== 'open' && <div className="lbl">{t(alert.state)}</div>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
