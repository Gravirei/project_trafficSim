'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

export type ThemeMode = 'dark' | 'light';

interface Appearance {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
}

const STORAGE_KEY = 'greenwave-appearance';

const AppearanceContext = createContext<Appearance | null>(null);

/**
 * Appearance is a personal preference, not an org setting: the server holds
 * the default and each operator overrides it locally. The attribute lives on
 * <html> so the token layer in globals.css can resolve derived colours.
 *
 * There is no accent setting: mint is the single accent, exactly as on the
 * marketing page.
 */
export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<ThemeMode>('dark');
  const firstRun = useRef(true);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as Partial<{ mode: ThemeMode }>;
      if (saved.mode === 'dark' || saved.mode === 'light') setMode(saved.mode);
    } catch {
      // A malformed or blocked storage entry just means we keep the default.
    }
  }, []);

  useEffect(() => {
    // The bootstrap script has already put the saved value on <html> before
    // first paint. Writing the default state here would repaint the page in the
    // wrong theme for a frame, so the first pass is skipped.
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    document.documentElement.dataset.theme = mode;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ mode }));
    } catch {
      // Storage can be unavailable in private modes; appearance still applies.
    }
  }, [mode]);

  useEffect(() => {
    // React owns <html> and drops any attribute it did not render whenever it
    // re-renders the element, which router.refresh() does on every locale
    // change. Without this the theme attribute disappears for a frame and the
    // page repaints in the other theme's colours.
    const root = document.documentElement;
    const observer = new MutationObserver(() => {
      if (root.dataset.theme !== mode) root.dataset.theme = mode;
    });
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, [mode]);

  return (
    <AppearanceContext.Provider value={{ mode, setMode }}>{children}</AppearanceContext.Provider>
  );
}

export function useAppearance(): Appearance {
  const ctx = useContext(AppearanceContext);
  if (!ctx) throw new Error('useAppearance must be used inside AppearanceProvider');
  return ctx;
}

/**
 * Runs before first paint so a saved light theme does not flash dark.
 */
export const appearanceBootstrapScript = `
(function(){try{
  var s=JSON.parse(localStorage.getItem('${STORAGE_KEY}')||'{}');
  document.documentElement.dataset.theme=(s.mode==='light'||s.mode==='dark')?s.mode:'dark';
}catch(e){
  document.documentElement.dataset.theme='dark';
}})();
`;
