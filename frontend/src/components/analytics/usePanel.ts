'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export interface Panel<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/**
 * One panel's data, so a slow or failing query blanks its own panels rather
 * than the whole page. `loader` must be memoised by the caller: a new identity
 * is treated as a new request.
 */
export function usePanel<T>(loader: () => Promise<T>, enabled = true): Panel<T> {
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
        setError(err instanceof Error ? err.message : 'Request failed');
      })
      .finally(() => {
        if (mine === generation.current) setLoading(false);
      });
  }, [loader, enabled, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  return { data, loading, error, reload };
}
