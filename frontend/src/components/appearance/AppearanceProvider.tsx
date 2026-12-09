'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

export type ThemeMode = 'dark' | 'light';
export type Accent = 'cobalt' | 'cyan' | 'violet';

interface Appearance {
  mode: ThemeMode;
  accent: Accent;
  setMode: (mode: ThemeMode) => void;
  setAccent: (accent: Accent) => void;
}

const STORAGE_KEY = 'greenwave-appearance';
const ACCENTS: Accent[] = ['cobalt', 'cyan', 'violet'];

const AppearanceContext = createContext<Appearance | null>(null);

/**
 * Appearance is a personal preference, not an org setting: the server holds
 * the default and each operator overrides it locally. Both attributes live on
 * <html> so the token layer in globals.css can resolve derived colours.
 */
export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<ThemeMode>('dark');
  const [accent, setAccent] = useState<Accent>('cobalt');
  const firstRun = useRef(true);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as Partial<{ mode: ThemeMode; accent: Accent }>;
      if (saved.mode === 'dark' || saved.mode === 'light') setMode(saved.mode);
      if (saved.accent && ACCENTS.includes(saved.accent)) setAccent(saved.accent);
    } catch {
      // A malformed or blocked storage entry just means we keep the defaults.
    }
  }, []);

  useEffect(() => {
    // The bootstrap script has already put the saved values on <html> before
    // first paint. Writing the default state here would repaint the page in the
    // wrong theme for a frame, so the first pass is skipped.
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    const root = document.documentElement;
    root.dataset.theme = mode;
    root.dataset.accent = accent;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ mode, accent }));
    } catch {
      // Storage can be unavailable in private modes; appearance still applies.
    }
  }, [mode, accent]);

  useEffect(() => {
    // React owns <html> and drops any attribute it did not render whenever it
    // re-renders the element, which router.refresh() does on every locale
    // change. Without this the theme attribute disappears for a frame and the
    // page repaints in the other theme's colours.
    const root = document.documentElement;
    const observer = new MutationObserver(() => {
      if (root.dataset.theme !== mode) root.dataset.theme = mode;
      if (root.dataset.accent !== accent) root.dataset.accent = accent;
    });
    observer.observe(root, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-accent'],
    });
    return () => observer.disconnect();
  }, [mode, accent]);

  return (
    <AppearanceContext.Provider value={{ mode, accent, setMode, setAccent }}>
      {children}
    </AppearanceContext.Provider>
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
  var r=document.documentElement;
  r.dataset.theme=(s.mode==='light'||s.mode==='dark')?s.mode:'dark';
  r.dataset.accent=(['cobalt','cyan','violet'].indexOf(s.accent)>-1)?s.accent:'cobalt';
}catch(e){
  document.documentElement.dataset.theme='dark';
  document.documentElement.dataset.accent='cobalt';
}})();
`;
