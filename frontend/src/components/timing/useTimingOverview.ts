'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useSession } from '@/components/auth/SessionProvider';
import type { ApiTimingOverviewRow } from '@/lib/api/types';

export interface TimingOverview {
  rows: ApiTimingOverviewRow[] | null;
  loading: boolean;
  /** What the request said, or null when it failed without a message. */
  error: string | null;
  reload: () => void;
}

/** The whole Timing plans list, read once and re-read on demand. */
export function useTimingOverview(enabled: boolean): TimingOverview {
  const { api } = useSession();
  const [rows, setRows] = useState<ApiTimingOverviewRow[] | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const generation = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    const mine = ++generation.current;
    setLoading(true);
    api
      .getTimingOverview()
      .then((result) => {
        if (mine !== generation.current) return;
        setRows(result);
        setError(null);
      })
      .catch((err: unknown) => {
        if (mine !== generation.current) return;
        setError(err instanceof Error ? err.message : null);
      })
      .finally(() => {
        if (mine === generation.current) setLoading(false);
      });
  }, [api, enabled, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  return { rows, loading, error, reload };
}
