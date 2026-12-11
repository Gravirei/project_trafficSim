import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PreferencesCard } from './PreferencesCard';
import type { ApiPreferencesCard } from '@/lib/api/types';

/**
 * The card's buttons apply a setting directly.
 *
 * Pressing one must not go back through the model: the summary card's period
 * buttons set the rule, and these do the same.
 */

const prefs = vi.hoisted(() => ({
  locale: 'en',
  theme: 'dark',
  setPreferences: vi.fn(),
  settingsOpen: false,
  setSettingsOpen: vi.fn(),
}));

vi.mock('@/components/preferences/PreferencesProvider', () => ({
  usePreferences: () => prefs,
}));

vi.mock('next-intl', async () => {
  const { default: messages } = await import('@/messages/en.json');
  const table: Record<string, unknown> = messages;
  return {
    useTranslations:
      (namespace?: string) =>
      (key: string): string => {
        const value = (namespace ? `${namespace}.${key}` : key)
          .split('.')
          .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], table);
        return typeof value === 'string' ? value : key;
      },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CARD: ApiPreferencesCard = {
  languages: [
    { code: 'en', nativeName: 'English' },
    { code: 'ja', nativeName: '日本語' },
    { code: 'zh', nativeName: '中文' },
    { code: 'ko', nativeName: '한국어' },
  ],
  themes: ['dark', 'light', 'system'],
  current: { locale: 'en', theme: 'dark' },
};

let container: HTMLDivElement;
let root: Root;

const buttons = (): HTMLButtonElement[] => [
  ...container.querySelectorAll<HTMLButtonElement>('.axc-period button'),
];

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  prefs.locale = 'en';
  prefs.theme = 'dark';
  prefs.setPreferences.mockReset();
  act(() => root.render(<PreferencesCard card={CARD} />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('the preferences card', () => {
  it('shows both rows, with the language names the server sent', () => {
    expect(buttons().map((button) => button.textContent)).toEqual([
      'English',
      '日本語',
      '中文',
      '한국어',
      'Dark',
      'Light',
      'System',
    ]);
  });

  it('marks what the console is showing now', () => {
    const pressed = buttons()
      .filter((button) => button.getAttribute('aria-pressed') === 'true')
      .map((button) => button.textContent);
    expect(pressed).toEqual(['English', 'Dark']);
  });

  it('applies a choice without asking the model', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    act(() => buttons()[3].click());
    expect(prefs.setPreferences).toHaveBeenCalledWith({ locale: 'ko' });

    act(() => buttons()[6].click());
    expect(prefs.setPreferences).toHaveBeenCalledWith({ theme: 'system' });

    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('follows the console when the setting is changed elsewhere', () => {
    prefs.locale = 'ko';
    prefs.theme = 'light';
    act(() => root.render(<PreferencesCard card={CARD} />));
    const pressed = buttons()
      .filter((button) => button.getAttribute('aria-pressed') === 'true')
      .map((button) => button.textContent);
    expect(pressed).toEqual(['한국어', 'Light']);
  });
});
