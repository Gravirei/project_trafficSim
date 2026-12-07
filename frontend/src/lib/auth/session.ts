const TOKEN_KEY = 'gw_jwt';

export { TOKEN_KEY };

/**
 * Only the bearer token is persisted. The account itself is always re-read
 * from `/api/auth/me`, so a role change, an assignment change or a forced
 * password reset takes effect on the next request rather than being masked by
 * a stale copy in localStorage.
 */
export function loadToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function saveToken(token: string): void {
  try {
    window.localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // Storage can be unavailable in private modes; the session then lasts
    // until the tab closes, which is acceptable.
  }
}

export function clearToken(): void {
  try {
    window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Nothing to clear if storage was never available.
  }
}

export function hasStoredToken(): boolean {
  return Boolean(loadToken());
}
