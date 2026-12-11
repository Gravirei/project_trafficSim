import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PreferencesProvider, usePreferences } from './PreferencesProvider';

/**
 * What a sign-in does to the browser's own settings.
 *
 * The account's saved choice wins over whatever this browser happened to be
 * showing, and a change made in the console is written to both at once.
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
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('signing in', () => {
  it('applies what the account saved over what this browser shows', async () => {
    state.saved = { locale: 'ko', theme: 'light' };
    act(() => {
      root.render(
        <PreferencesProvider>
          <Probe />
        </PreferencesProvider>
      );
    });
    await settle();

    expect(state.getPreferences).toHaveBeenCalledTimes(1);
    expect(state.select).toHaveBeenCalledWith('ko');
    expect(state.setMode).toHaveBeenCalledWith('light');
  });

  it('leaves the browser alone when the account never chose', async () => {
    act(() => {
      root.render(
        <PreferencesProvider>
          <Probe />
        </PreferencesProvider>
      );
    });
    await settle();

    expect(state.select).not.toHaveBeenCalled();
    expect(state.setMode).not.toHaveBeenCalled();
  });

  it('asks once per account, not on every render', async () => {
    act(() => {
      root.render(
        <PreferencesProvider>
          <Probe />
        </PreferencesProvider>
      );
    });
    await settle();
    act(() => {
      root.render(
        <PreferencesProvider>
          <Probe />
        </PreferencesProvider>
      );
    });
    await settle();

    expect(state.getPreferences).toHaveBeenCalledTimes(1);
  });

  it('reads nothing while nobody is signed in', async () => {
    state.status = 'anonymous';
    act(() => {
      root.render(
        <PreferencesProvider>
          <Probe />
        </PreferencesProvider>
      );
    });
    await settle();

    expect(state.getPreferences).not.toHaveBeenCalled();
  });
});

describe('changing a setting from the console', () => {
  it('applies it here and saves it for the account', async () => {
    act(() => {
      root.render(
        <PreferencesProvider>
          <Probe />
        </PreferencesProvider>
      );
    });
    await settle();

    act(() => container.querySelector<HTMLButtonElement>('.both')!.click());

    expect(state.select).toHaveBeenCalledWith('ko');
    expect(state.setMode).toHaveBeenCalledWith('light');
    expect(state.updatePreferences).toHaveBeenCalledWith({ locale: 'ko', theme: 'light' });
    expect(now()).toBe('en|dark');
  });

  it('saves only what was named', async () => {
    act(() => {
      root.render(
        <PreferencesProvider>
          <Probe />
        </PreferencesProvider>
      );
    });
    await settle();

    act(() => container.querySelector<HTMLButtonElement>('.theme')!.click());

    expect(state.select).not.toHaveBeenCalled();
    expect(state.setMode).toHaveBeenCalledWith('system');
    expect(state.updatePreferences).toHaveBeenCalledWith({ theme: 'system' });
  });
});
