'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import type { ApiAiDecision } from '@/lib/api/types';

export function AiPanel({ junctionId, canCommand }: { junctionId: string; canCommand: boolean }) {
  const t = useTranslations('ai');
  const { api } = useSession();
  const [decisions, setDecisions] = useState<ApiAiDecision[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setDecisions(await api.getAiDecisions(junctionId, 5));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : null);
    }
  }, [api, junctionId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function explain() {
    setBusy(true);
    try {
      await api.explainJunction(junctionId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-6 border-t border-hair pt-5">
      <div className="flex items-center justify-between">
        <div className="lbl">{t('decisions')}</div>
        <button
          type="button"
          disabled={!canCommand || busy}
          onClick={explain}
          className="text-[12px] text-muted transition-colors hover:text-fg disabled:opacity-35"
        >
          {busy ? t('thinking') : t('explain')}
        </button>
      </div>

      {error && <p className="mt-2 text-[12px] text-fault">{error}</p>}

      {decisions.length === 0 && !error && (
        <p className="mt-2 text-[12px] text-faint">{t('noDecisions')}</p>
      )}

      <div className="mt-3 space-y-3">
        {decisions.map((decision) => (
          <div key={decision.id} className="border-b border-hair pb-3 last:border-b-0">
            <div className="flex items-center justify-between">
              <span className="lbl">{decision.accepted ? t('applied') : t('rejected')}</span>
              <span className="mono text-[11px] text-faint">
                {new Date(decision.decided_at).toISOString().slice(11, 19)}
              </span>
            </div>
            {decision.reasoning && (
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">
                {decision.reasoning}
              </p>
            )}
            {!decision.accepted && decision.reject_reason && (
              <p className="mt-1.5 text-[12px] text-warn">{decision.reject_reason}</p>
            )}
            {decision.applied !== null && Object.keys(decision.applied as object).length > 0 && (
              <p className="mono mt-1.5 text-[11px] text-faint">
                {JSON.stringify(decision.applied)}
              </p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
