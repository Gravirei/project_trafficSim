'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ApiError, createApi, type ApiClient } from '@/lib/api/client';
import type { ApiSession } from '@/lib/api/types';
import { clearToken, loadToken, saveToken } from '@/lib/auth/session';
import { applySavedPreferences } from '@/lib/preferences/account';

export type SessionStatus = 'loading' | 'anonymous' | 'password-change-required' | 'ready';

interface SessionContextValue {
  status: SessionStatus;
  session: ApiSession | null;
  api: ApiClient;
  login: (email: string, password: string) => Promise<void>;
  logout: () => void;
  refresh: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

const BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<SessionStatus>('loading');
  const [session, setSession] = useState<ApiSession | null>(null);

  // The client reads the token from storage on every call so it never has to
  // be threaded through component props.
  const api = useMemo(() => createApi({ baseUrl: BASE_URL, getToken: loadToken }), []);

  const applySession = useCallback((next: ApiSession) => {
    setSession(next);
    setStatus(next.user.mustChangePassword ? 'password-change-required' : 'ready');
  }, []);

  const refresh = useCallback(async () => {
    if (!loadToken()) {
      setSession(null);
      setStatus('anonymous');
      return;
    }
    try {
      applySession(await api.me());
    } catch (err) {
      // Only a definitive rejection ends the session; a network blip should
      // not sign the operator out mid-shift.
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        clearToken();
        setSession(null);
        setStatus('anonymous');
        return;
      }
      setStatus('anonymous');
    }
  }, [api, applySession]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const login = useCallback(
    async (email: string, password: string) => {
      const result = await api.login(email, password);
      saveToken(result.token);
      // Signing in is the one moment the account's saved language and theme
      // win: this browser may never have seen this account. They are written
      // before the session is applied, so the console opens in them.
      await applySavedPreferences(api);
      applySession(await api.me());
    },
    [api, applySession]
  );

  const logout = useCallback(() => {
    clearToken();
    setSession(null);
    setStatus('anonymous');
  }, []);

  const value = useMemo(
    () => ({ status, session, api, login, logout, refresh }),
    [status, session, api, login, logout, refresh]
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside SessionProvider');
  return ctx;
}
