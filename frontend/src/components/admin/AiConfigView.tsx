'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import type { ApiAiConfigResponse, ApiAutonomy } from '@/lib/api/types';

export function AiConfigView() {
  const t = useTranslations('ai');
  const { api } = useSession();
  const [state, setState] = useState<ApiAiConfigResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [apiKey, setApiKey] = useState('');

  const load = useCallback(async () => {
    try {
      setState(await api.getAiConfig());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : null);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(patch: Parameters<typeof api.updateAiConfig>[0]) {
    setBusy(true);
    try {
      setState(await api.updateAiConfig(patch));
      setApiKey('');
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : null);
    } finally {
      setBusy(false);
    }
  }

  if (!state) {
    return (
      <div className="grid h-full place-items-center">
        <p className="text-[13px] text-faint">{error ?? t('loading')}</p>
      </div>
    );
  }

  const config = state.config;

  return (
    <div className="h-full overflow-y-auto px-8 py-10">
      <div className="lbl">{t('title')}</div>
      <h1 className="mt-2 text-3xl font-light tracking-[-0.02em]">{t('heading')}</h1>
      <p className="mt-3 max-w-xl text-[13.5px] leading-relaxed text-muted">{t('lead')}</p>

      {error && (
        <p role="alert" className="mt-6 text-[13px] text-fault">
          {error}
        </p>
      )}

      <section className="mt-10 grid gap-6 md:grid-cols-2">
        <div>
          <label htmlFor="baseUrl" className="lbl block">
            {t('baseUrl')}
          </label>
          <input
            id="baseUrl"
            defaultValue={config.baseUrl}
            onBlur={(e) => save({ baseUrl: e.target.value })}
            className="mt-2 h-9 w-full border-b border-hair2 bg-transparent text-[13.5px] outline-none focus:border-accent"
          />
        </div>

        <div>
          <label htmlFor="model" className="lbl block">
            {t('model')}
          </label>
          <input
            id="model"
            defaultValue={config.model}
            onBlur={(e) => save({ model: e.target.value })}
            className="mt-2 h-9 w-full border-b border-hair2 bg-transparent text-[13.5px] outline-none focus:border-accent"
          />
        </div>

        <div>
          <label htmlFor="apiKey" className="lbl block">
            {t('apiKey')} {state.hasKey ? `· ${t('keySet')}` : `· ${t('keyUnset')}`}
          </label>
          <input
            id="apiKey"
            type="password"
            value={apiKey}
            placeholder={state.hasKey ? '••••••••••••' : t('keyPlaceholder')}
            onChange={(e) => setApiKey(e.target.value)}
            className="mt-2 h-9 w-full border-b border-hair2 bg-transparent text-[13.5px] outline-none focus:border-accent"
          />
          <button
            type="button"
            disabled={busy || apiKey.length < 8}
            onClick={() => save({ apiKey })}
            className="mt-3 text-[12.5px] text-muted transition-colors hover:text-fg disabled:opacity-35"
          >
            {t('saveKey')}
          </button>
        </div>

        <div>
          <label htmlFor="interval" className="lbl block">
            {t('interval')}
          </label>
          <input
            id="interval"
            type="number"
            min={60}
            max={86400}
            defaultValue={config.reviewIntervalS}
            onBlur={(e) => save({ reviewIntervalS: Number(e.target.value) })}
            className="mt-2 h-9 w-full border-b border-hair2 bg-transparent text-[13.5px] outline-none focus:border-accent"
          />
        </div>

        <div>
          <label htmlFor="cap" className="lbl block">
            {t('dailyCap')}
          </label>
          <input
            id="cap"
            type="number"
            min={0.01}
            step={0.5}
            defaultValue={config.dailyCapUsd}
            onBlur={(e) => save({ dailyCapUsd: Number(e.target.value) })}
            className="mt-2 h-9 w-full border-b border-hair2 bg-transparent text-[13.5px] outline-none focus:border-accent"
          />
          <p className="mt-2 text-[12px] text-faint">
            {t('spentToday', {
              spent: Number(state.spend.spent_usd).toFixed(2),
              cap: config.dailyCapUsd.toFixed(2),
              reviews: state.spend.reviews,
            })}
          </p>
        </div>

        <div>
          <label htmlFor="autonomy" className="lbl block">
            {t('enabled')}
          </label>
          <select
            id="autonomy"
            value={config.autonomy}
            onChange={(e) => save({ autonomy: e.target.value as ApiAutonomy })}
            className="mt-2 h-9 w-full border-b border-hair2 bg-transparent text-[13.5px] outline-none focus:border-accent"
          >
            <option value="off">Off</option>
            <option value="suggest">Suggest only</option>
            <option value="auto">Auto within limits</option>
          </select>
          <span className="mt-1 block text-[12px] text-faint">{t('enabledHint')}</span>
        </div>
      </section>
    </div>
  );
}
