import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider, useSession } from './SessionProvider';

/**
 * A sign-in is the only moment the account's saved language and theme win.
 *
 * They have to be written before the session is applied, or the console opens
 * in whatever this browser happened to be showing and then swaps.
 */

const api = vi.hoisted(() => ({
  login: vi.fn(),
  me: vi.fn(),
  getPreferences: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({
  createApi: () => api,
  ApiError: class ApiError extends Error {
    constructor(
      public status: number,
      message: string
    ) {
      super(message);
    }
  },
}));

vi.mock('@/lib/auth/session', () => ({
  loadToken: () => null,
  saveToken: vi.fn(),
  clearToken: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function Probe() {
  const { status, login } = useSession();
  return (
    <div>
      <span className="status">{status}</span>
      <button type="button" onClick={() => void login('a@b.c', 'secret')}>
        sign in
      </button>
    </div>
  );
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  document.cookie = 'NEXT_LOCALE=en; path=/';
  window.localStorage.setItem('greenwave-appearance', JSON.stringify({ mode: 'dark' }));

  api.login.mockReset().mockResolvedValue({ token: 'tok' });
  api.me.mockReset().mockResolvedValue({
    user: { id: 1, username: 'admin', role: 'ADMIN', mustChangePassword: false },
    subsystemIds: [],
    controllableJunctionIds: null,
  });
  api.getPreferences.mockReset().mockResolvedValue({ locale: 'ko', theme: 'light' });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  window.localStorage.clear();
});

describe('signing in', () => {
  it('writes the saved language and theme before the session is applied', async () => {
    const order: string[] = [];
    api.getPreferences.mockImplementation(async () => {
      order.push('preferences');
      return { locale: 'ko', theme: 'light' };
    });
    api.me.mockImplementation(async () => {
      order.push('me');
      return {
        user: { id: 1, username: 'admin', role: 'ADMIN', mustChangePassword: false },
        subsystemIds: [],
        controllableJunctionIds: null,
      };
    });

    act(() => {
      root.render(
        <SessionProvider>
          <Probe />
        </SessionProvider>
      );
    });
    await act(async () => {
      container.querySelector('button')!.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(order).toEqual(['preferences', 'me']);
    expect(document.cookie).toContain('NEXT_LOCALE=ko');
    expect(window.localStorage.getItem('greenwave-appearance')).toBe('{"mode":"light"}');
  });

  it('keeps this browser’s settings when the account has none', async () => {
    api.getPreferences.mockResolvedValue({ locale: null, theme: null });

    act(() => {
      root.render(
        <SessionProvider>
          <Probe />
        </SessionProvider>
      );
    });
    await act(async () => {
      container.querySelector('button')!.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(document.cookie).toContain('NEXT_LOCALE=en');
    expect(window.localStorage.getItem('greenwave-appearance')).toBe('{"mode":"dark"}');
  });

  it('still signs in when the saved settings cannot be read', async () => {
    api.getPreferences.mockRejectedValue(new Error('offline'));

    act(() => {
      root.render(
        <SessionProvider>
          <Probe />
        </SessionProvider>
      );
    });
    await act(async () => {
      container.querySelector('button')!.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('.status')?.textContent).toBe('ready');
  });
});
