'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { TranslateFn } from './experimentCompare';

export interface Panel<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/**
 * One panel's data, so a slow or failing query blanks its own panels rather
 * than the whole page. `loader` must be memoised by the caller: a new identity
 * is treated as a new request. `t` names the fallback shown when a failure
 * carries no message of its own.
 */
export function usePanel<T>(loader: () => Promise<T>, enabled: boolean, t: TranslateFn): Panel<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const generation = useRef(0);

  useEffect(() => {
    if (!enabled) {
      setData(null);
      setLoading(false);
      setError(null);
      return;
    }
    const mine = ++generation.current;
    setLoading(true);
    loader()
      .then((result) => {
        if (mine !== generation.current) return;
        setData(result);
        setError(null);
      })
      .catch((err: unknown) => {
        if (mine !== generation.current) return;
        setError(err instanceof Error ? err.message : t('requestFailed'));
      })
      .finally(() => {
        if (mine === generation.current) setLoading(false);
      });
  }, [loader, enabled, nonce, t]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  return { data, loading, error, reload };
}
