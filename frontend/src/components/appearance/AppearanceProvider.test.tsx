import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppearanceProvider, appearanceBootstrapScript } from './AppearanceProvider';

/**
 * The script that runs before first paint, and what `system` does afterwards.
 *
 * `system` has to be resolved there as well, or a reader whose desktop is
 * light still gets a dark first frame and watches the page change colour.
 */

const STORAGE_KEY = 'greenwave-appearance';

function stubMatchMedia(prefersDark: boolean): { fire: () => void } {
  const listeners = new Set<() => void>();
  let dark = prefersDark;
  window.matchMedia = ((query: string) => ({
    get matches() {
      return query.includes('dark') ? dark : !dark;
    },
    media: query,
    onchange: null,
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  return {
    fire: () => {
      dark = !dark;
      for (const listener of listeners) listener();
    },
  };
}

function resolve(mode: string | null, prefersDark: boolean): string | undefined {
  window.localStorage.clear();
  if (mode) window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ mode }));
  delete document.documentElement.dataset.theme;
  stubMatchMedia(prefersDark);
  new Function(appearanceBootstrapScript)();
  return document.documentElement.dataset.theme;
}

afterEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
  vi.restoreAllMocks();
});

describe('the appearance bootstrap script', () => {
  it('keeps a saved dark or light theme', () => {
    expect(resolve('dark', false)).toBe('dark');
    expect(resolve('light', true)).toBe('light');
  });

  it('resolves system from what the operating system asks for', () => {
    expect(resolve('system', true)).toBe('dark');
    expect(resolve('system', false)).toBe('light');
  });

  it('falls back to dark when nothing is saved or the entry is unreadable', () => {
    expect(resolve(null, false)).toBe('dark');
    window.localStorage.setItem(STORAGE_KEY, '{not json');
    delete document.documentElement.dataset.theme;
    new Function(appearanceBootstrapScript)();
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('falls back to dark when the system cannot be asked', () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ mode: 'system' }));
    delete document.documentElement.dataset.theme;
    // A browser with no matchMedia at all.
    (window as { matchMedia?: unknown }).matchMedia = undefined;
    new Function(appearanceBootstrapScript)();
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('following the operating system', () => {
  let container: HTMLDivElement;
  let root: Root;

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    window.localStorage.clear();
    delete document.documentElement.dataset.theme;
  });

  it('repaints when the system switches while the page is open', () => {
    const media = stubMatchMedia(true);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ mode: 'system' }));
    document.documentElement.dataset.theme = 'dark';

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    act(() => {
      root.render(<AppearanceProvider>{null}</AppearanceProvider>);
    });

    expect(document.documentElement.dataset.theme).toBe('dark');

    act(() => media.fire());
    expect(document.documentElement.dataset.theme).toBe('light');

    act(() => media.fire());
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});
