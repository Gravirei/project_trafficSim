'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import type { ApiAlert, ApiDevice } from '@/lib/api/types';

function commsColour(state: ApiDevice['comms_state']): string {
  if (state === 'offline') return 'var(--fault)';
  if (state === 'degraded') return 'var(--warn)';
  return 'var(--ok)';
}

export function DashboardView() {
  const t = useTranslations('alerts');
  const { api } = useSession();
  const [fleet, setFleet] = useState<ApiDevice[]>([]);
  const [alerts, setAlerts] = useState<ApiAlert[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [devices, open] = await Promise.all([api.getFleet(), api.getAlerts('open')]);
      setFleet(devices);
      setAlerts(open);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : null);
    }
  }, [api]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 10_000);
    return () => clearInterval(timer);
  }, [load]);

  const critical = alerts.filter((a) => a.severity === 'critical').length;
  const healthy = fleet.filter(
    (d) => d.comms_state === 'online' && d.power_state === 'mains' && d.detector_faults === 0
  ).length;

  return (
    <div className="h-full overflow-y-auto px-8 py-10">
      {error && (
        <p role="alert" className="mb-6 text-[13px] text-fault">
          {error}
        </p>
      )}

      <div className="grid gap-8 md:grid-cols-3">
        <div>
          <div className="numeral text-[40px]">{alerts.length}</div>
          <div className="lbl mt-1">{t('openAlerts')}</div>
          {critical > 0 && (
            <div className="mt-1 text-[12px] text-fault">
              {critical} {t('critical')}
            </div>
          )}
        </div>
        <div>
          <div className="numeral text-[40px]">
            {healthy}
            <span className="text-[20px] text-muted">/{fleet.length}</span>
          </div>
          <div className="lbl mt-1">{t('devices')}</div>
        </div>
        <div>
          <div className="numeral text-[40px]">{fleet.length}</div>
          <div className="lbl mt-1">{t('fleet')}</div>
        </div>
      </div>

      <section className="mt-12">
        <div className="lbl mb-3">{t('fleet')}</div>
        <div className="border-t border-hair">
          <div className="grid grid-cols-12 gap-4 border-b border-hair py-2">
            <span className="lbl col-span-4">{t('comms')}</span>
            <span className="lbl col-span-3">{t('power')}</span>
            <span className="lbl col-span-3">{t('detectors')}</span>
            <span className="lbl col-span-2">{t('firmware')}</span>
          </div>
          {fleet.map((device) => (
            <div
              key={device.junction_id}
              className="grid grid-cols-12 gap-4 border-b border-hair py-3"
            >
              <div className="col-span-4 flex items-center gap-2.5">
                <span className="dot" style={{ background: commsColour(device.comms_state) }} />
                <span className="mono text-[12px]">{device.cabinet_id}</span>
              </div>
              <div className="col-span-3 text-[13px] text-muted">{t(device.power_state)}</div>
              <div className="col-span-3 text-[13px] text-muted">
                {device.detector_faults > 0 ? (
                  <span className="text-fault">
                    {device.detector_faults}/{device.detector_total}
                  </span>
                ) : (
                  t('ok')
                )}
              </div>
              <div className="mono col-span-2 text-[12px] text-faint">{device.firmware}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="mt-12">
        <div className="mb-3 flex items-center justify-between">
          <span className="lbl">{t('openAlerts')}</span>
          <Link href="/app/alerts" className="text-[12.5px] text-muted hover:text-fg">
            {t('all')}
          </Link>
        </div>
        <div className="border-t border-hair">
          {alerts.length === 0 && <p className="py-8 text-[13px] text-faint">{t('healthy')}</p>}
          {alerts.slice(0, 8).map((alert) => (
            <div key={alert.id} className="flex items-start gap-3 border-b border-hair py-3">
              <span
                className="dot mt-1.5"
                style={{
                  background:
                    alert.severity === 'critical'
                      ? 'var(--fault)'
                      : alert.severity === 'warning'
                        ? 'var(--warn)'
                        : 'var(--accent)',
                }}
              />
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px]">{alert.title}</div>
                {alert.detail && (
                  <p className="mt-1 truncate text-[12.5px] text-muted">{alert.detail}</p>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
