'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSession } from '@/components/auth/SessionProvider';
import type { ApiTimingHistoryRow, ApiTimingPlan, ApiTimingSuggestion } from '@/lib/api/types';

/**
 * What the desk shows about a junction's timing: the plan, the flows it is
 * measured against, and what changed it.
 *
 * The flows come from the same endpoint as the suggestion, so the load the
 * card shows and the greens the suggestion proposes describe the same traffic.
 */

export interface TimingData {
  plan: ApiTimingPlan | null;
  suggest: ApiTimingSuggestion | null;
  history: ApiTimingHistoryRow[];
  loading: boolean;
  /** What went wrong reading the plan, or null. */
  error: string | null;
  /** The history is not for this account to read, so the card stays away. */
  historyHidden: boolean;
  refresh: () => Promise<void>;
}

export function useTimingData(junctionId: string): TimingData {
  const { api } = useSession();
  const [plan, setPlan] = useState<ApiTimingPlan | null>(null);
  const [suggest, setSuggest] = useState<ApiTimingSuggestion | null>(null);
  const [history, setHistory] = useState<ApiTimingHistoryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [historyHidden, setHistoryHidden] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [nextPlan, nextSuggest] = await Promise.all([
        api.getTiming(junctionId),
        api.suggestTiming(junctionId),
      ]);
      setPlan(nextPlan);
      setSuggest(nextSuggest);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : null);
    } finally {
      setLoading(false);
    }
    try {
      setHistory(await api.getTimingHistory(junctionId));
      setHistoryHidden(false);
    } catch {
      setHistoryHidden(true);
    }
  }, [api, junctionId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { plan, suggest, history, loading, error, historyHidden, refresh };
}
