import { createApi, type ApiClient } from '@/lib/api/client';
import { hasStoredToken, loadToken } from '@/lib/auth/session';
import type { ApiLocale, ApiThemeMode } from '@/lib/api/types';
import { writeLocale, writeThemeMode } from './browser';

const BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

/** The token is read on every call, so a sign-out between two uses counts. */
export const preferencesApi: ApiClient = createApi({ baseUrl: BASE_URL, getToken: loadToken });

/**
 * Saves a choice for the account, when this browser is signed in at all.
 *
 * It never waits and never reports: the choice is already applied here, and a
 * save that fails is reconciled the next time the console opens.
 */
export function savePreferences(patch: { locale?: ApiLocale; theme?: ApiThemeMode }): void {
  if (!hasStoredToken()) return;
  void preferencesApi.updatePreferences(patch).catch(() => {
    // Nothing to undo: the browser already shows what the reader chose.
  });
}

/**
 * Writes the account's saved settings into this browser.
 *
 * A sign-in is the only moment the account wins: the reader may be on a
 * browser that has never seen this account. After it, the browser is the
 * source of truth, so a choice made since is never overwritten by an older
 * saved value.
 */
export async function applySavedPreferences(api: ApiClient): Promise<void> {
  try {
    const saved = await api.getPreferences();
    if (saved.locale) writeLocale(saved.locale);
    if (saved.theme) writeThemeMode(saved.theme);
  } catch {
    // Nothing saved, or the server is out of reach: this browser's own
    // settings stand.
  }
}
