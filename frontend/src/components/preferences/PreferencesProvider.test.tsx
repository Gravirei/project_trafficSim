import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PreferencesProvider, usePreferences } from './PreferencesProvider';

/**
 * Who wins when the browser and the account disagree.
 *
 * The account's copy is written at sign-in and nowhere else; after that the
 * browser holds the latest choice, so opening the console must never put an
 * older saved value back on screen — it brings the account up to date instead.
 */

const state = vi.hoisted(() => ({
  status: 'ready' as string,
  userId: 7,
  saved: { locale: null as string | null, theme: null as string | null },
  getPreferences: vi.fn(),
  updatePreferences: vi.fn(),
  mode: 'dark' as string,
  setMode: vi.fn(),
  locale: 'en' as string,
  select: vi.fn(),
}));

vi.mock('@/components/auth/SessionProvider', () => ({
  useSession: () => ({
    status: state.status,
    session: { user: { id: state.userId } },
    api: { getPreferences: state.getPreferences, updatePreferences: state.updatePreferences },
  }),
}));

vi.mock('@/components/appearance/AppearanceProvider', () => ({
  useAppearance: () => ({ mode: state.mode, resolved: state.mode, setMode: state.setMode }),
}));

vi.mock('@/lib/i18n/useLocaleSwitch', () => ({
  useLocaleSwitch: () => ({ locale: state.locale, pending: false, select: state.select }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

/** Reports what the provider holds, and offers two ways to change it. */
function Probe() {
  const { locale, theme, setPreferences } = usePreferences();
  return (
    <div>
      <span className="now">{`${locale}|${theme}`}</span>
      <button
        type="button"
        className="both"
        onClick={() => setPreferences({ locale: 'ko', theme: 'light' })}
      >
        change both
      </button>
      <button type="button" className="theme" onClick={() => setPreferences({ theme: 'system' })}>
        change theme
      </button>
    </div>
  );
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

const now = (): string => container.querySelector('.now')?.textContent ?? '';

/** What this browser is showing, as the provider reads it. */
function browser(locale: string | null, theme: string | null): void {
  document.cookie = locale ? `NEXT_LOCALE=${locale}; path=/` : 'NEXT_LOCALE=; path=/; max-age=0';
  if (theme) window.localStorage.setItem('greenwave-appearance', JSON.stringify({ mode: theme }));
  else window.localStorage.removeItem('greenwave-appearance');
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  state.status = 'ready';
  state.userId = 7;
  state.saved = { locale: null, theme: null };
  state.mode = 'dark';
  state.locale = 'en';
  state.getPreferences.mockReset().mockImplementation(() => Promise.resolve(state.saved));
  state.updatePreferences.mockReset().mockImplementation(() => Promise.resolve(state.saved));
  state.setMode.mockReset();
  state.select.mockReset();
  browser('en', 'dark');
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  window.localStorage.clear();
});

function mount(): void {
  act(() => {
    root.render(
      <PreferencesProvider>
        <Probe />
      </PreferencesProvider>
    );
  });
}

describe('opening the console', () => {
  it('never puts an older saved setting back on screen', async () => {
    state.saved = { locale: 'ko', theme: 'light' };
    state.locale = 'zh';
    state.mode = 'dark';
    browser('zh', 'dark');
    mount();
    await settle();

    expect(state.select).not.toHaveBeenCalled();
    expect(state.setMode).not.toHaveBeenCalled();
    expect(now()).toBe('zh|dark');
  });

  it('brings the account up to date with what this browser shows', async () => {
    state.saved = { locale: 'ko', theme: 'light' };
    browser('zh', 'dark');
    mount();
    await settle();

    expect(state.updatePreferences).toHaveBeenCalledWith({ locale: 'zh', theme: 'dark' });
  });

  it('saves nothing when the account already agrees', async () => {
    state.saved = { locale: 'en', theme: 'dark' };
    browser('en', 'dark');
    mount();
    await settle();

    expect(state.getPreferences).toHaveBeenCalledTimes(1);
    expect(state.updatePreferences).not.toHaveBeenCalled();
  });

  it('writes the browser’s setting when the account never chose one', async () => {
    state.saved = { locale: null, theme: null };
    browser('ja', 'light');
    mount();
    await settle();

    expect(state.updatePreferences).toHaveBeenCalledWith({ locale: 'ja', theme: 'light' });
  });

  it('asks once per account, not on every render', async () => {
    mount();
    await settle();
    mount();
    await settle();

    expect(state.getPreferences).toHaveBeenCalledTimes(1);
  });

  it('reads nothing while nobody is signed in', async () => {
    state.status = 'anonymous';
    mount();
    await settle();

    expect(state.getPreferences).not.toHaveBeenCalled();
    expect(state.updatePreferences).not.toHaveBeenCalled();
  });
});

describe('changing a setting from the console', () => {
  it('applies it here and saves it for the account', async () => {
    mount();
    await settle();

    act(() => container.querySelector<HTMLButtonElement>('.both')!.click());

    expect(state.select).toHaveBeenCalledWith('ko');
    expect(state.setMode).toHaveBeenCalledWith('light');
    expect(state.updatePreferences).toHaveBeenCalledWith({ locale: 'ko', theme: 'light' });
  });

  it('saves only what was named', async () => {
    mount();
    await settle();

    act(() => container.querySelector<HTMLButtonElement>('.theme')!.click());

    expect(state.select).not.toHaveBeenCalled();
    expect(state.setMode).toHaveBeenCalledWith('system');
    expect(state.updatePreferences).toHaveBeenCalledWith({ theme: 'system' });
  });
});
