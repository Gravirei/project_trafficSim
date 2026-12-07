import { describe, it, expect, beforeEach } from 'vitest';
import { TOKEN_KEY, loadToken, saveToken, clearToken, hasStoredToken } from '../session';

describe('auth token persistence', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('returns null when nothing is stored', () => {
    expect(loadToken()).toBeNull();
    expect(hasStoredToken()).toBe(false);
  });

  it('saves and restores a token', () => {
    saveToken('jwt-token-abc');
    expect(localStorage.getItem(TOKEN_KEY)).toBe('jwt-token-abc');
    expect(loadToken()).toBe('jwt-token-abc');
    expect(hasStoredToken()).toBe(true);
  });

  it('clearToken removes the key', () => {
    saveToken('jwt-token-abc');
    clearToken();
    expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
    expect(loadToken()).toBeNull();
  });
});
