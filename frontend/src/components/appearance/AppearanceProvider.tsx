'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

/** What a person chooses; `system` follows the operating system. */
export type ThemeMode = 'dark' | 'light' | 'system';
/** What is on screen, which is what the map, the charts and the desk paint. */
export type ResolvedTheme = 'dark' | 'light';

interface Appearance {
  mode: ThemeMode;
  /** `mode` with `system` resolved, so nothing downstream has to ask again. */
  resolved: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
}

const STORAGE_KEY = 'greenwave-appearance';
const DARK_QUERY = '(prefers-color-scheme: dark)';

const AppearanceContext = createContext<Appearance | null>(null);

function systemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'dark';
  return window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light';
}

/**
 * Appearance is a personal preference, not an org setting: each operator
 * overrides the default locally, and the account keeps a copy so another
 * browser starts where this one left off. The attribute lives on <html> so the
 * token layer in globals.css can resolve derived colours.
 *
 * There is no accent setting: mint is the single accent, exactly as on the
 * marketing page.
 */
export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<ThemeMode>('dark');
  const [system, setSystem] = useState<ResolvedTheme>('dark');
  const firstRun = useRef(true);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as Partial<{ mode: ThemeMode }>;
      if (saved.mode === 'dark' || saved.mode === 'light' || saved.mode === 'system') {
        setMode(saved.mode);
      }
    } catch {
      // A malformed or blocked storage entry just means we keep the default.
    }
  }, []);

  // The operating system can switch while the page is open, and `system` has to
  // follow it then rather than at the next load.
  useEffect(() => {
    setSystem(systemTheme());
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(DARK_QUERY);
    const onChange = () => setSystem(systemTheme());
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  const resolved: ResolvedTheme = mode === 'system' ? system : mode;

  useEffect(() => {
    // The bootstrap script has already put the saved value on <html> before
    // first paint. Writing the default state here would repaint the page in the
    // wrong theme for a frame, so the first pass is skipped.
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    document.documentElement.dataset.theme = resolved;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ mode }));
    } catch {
      // Storage can be unavailable in private modes; appearance still applies.
    }
  }, [mode, resolved]);

  useEffect(() => {
    // React owns <html> and drops any attribute it did not render whenever it
    // re-renders the element, which router.refresh() does on every locale
    // change. Without this the theme attribute disappears for a frame and the
    // page repaints in the other theme's colours.
    const root = document.documentElement;
    const observer = new MutationObserver(() => {
      if (root.dataset.theme !== resolved) root.dataset.theme = resolved;
    });
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, [resolved]);

  return (
    <AppearanceContext.Provider value={{ mode, resolved, setMode }}>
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
 * Runs before first paint so a saved light theme does not flash dark. `system`
 * is resolved here too, or a reader on a light desktop would still get the
 * dark first frame.
 */
export const appearanceBootstrapScript = `
(function(){try{
  var s=JSON.parse(localStorage.getItem('${STORAGE_KEY}')||'{}');
  var m=(s.mode==='light'||s.mode==='dark'||s.mode==='system')?s.mode:'dark';
  var d=m;
  if(m==='system'){
    var q=window.matchMedia&&window.matchMedia('${DARK_QUERY}');
    d=q?(q.matches?'dark':'light'):'dark';
  }
  document.documentElement.dataset.theme=d;
}catch(e){
  document.documentElement.dataset.theme='dark';
}})();
`;
