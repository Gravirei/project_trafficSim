import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsMenu } from './SettingsMenu';

/**
 * The gear and the menu it opens, in both sidebar states.
 *
 * The rail's width is the shell's business, so what is checked here is that
 * the control behaves the same whichever state it is drawn in: the gear names
 * itself, the menu is a menu, the arrows move between the options, Escape
 * closes it and hands the focus back, and a choice applies at once.
 */

const prefs = vi.hoisted(() => ({
  locale: 'en',
  theme: 'dark',
  settingsOpen: false,
  setPreferences: vi.fn(),
  setSettingsOpen: vi.fn(),
}));

vi.mock('@/components/preferences/PreferencesProvider', () => ({
  usePreferences: () => ({
    locale: prefs.locale,
    theme: prefs.theme,
    settingsOpen: prefs.settingsOpen,
    setPreferences: prefs.setPreferences,
    setSettingsOpen: prefs.setSettingsOpen,
  }),
}));

// The icon library resolves the workspace's other copy of React, which this
// render cannot share. The gear is decoration; the button around it is not.
vi.mock('lucide-react', () => ({ Settings: () => null }));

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

let container: HTMLDivElement;
let root: Root;

/** Draws the gear in a rail of either width, with the menu open or closed. */
function draw(collapsed: boolean, open = prefs.settingsOpen): void {
  prefs.settingsOpen = open;
  act(() => {
    root.render(
      <aside data-collapsed={collapsed ? 'true' : 'false'}>
        <SettingsMenu />
      </aside>
    );
  });
}

const gear = (): HTMLButtonElement => container.querySelector<HTMLButtonElement>('.gear')!;
const menu = (): HTMLElement | null => container.querySelector<HTMLElement>('[role="menu"]');
const items = (): HTMLButtonElement[] => [
  ...(container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []),
];
const current = (): string[] =>
  items()
    .filter((item) => item.getAttribute('aria-current') === 'true')
    .map((item) => item.textContent ?? '');

function press(key: string): void {
  act(() => {
    menu()!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  prefs.locale = 'en';
  prefs.theme = 'dark';
  prefs.settingsOpen = false;
  prefs.setPreferences.mockReset();
  prefs.setSettingsOpen.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe.each([
  ['expanded', false],
  ['collapsed', true],
])('the settings menu, %s', (_name, collapsed) => {
  it('names the gear and says it opens a menu', () => {
    draw(collapsed);
    expect(gear().getAttribute('aria-label')).toBe('Settings');
    expect(gear().getAttribute('aria-haspopup')).toBe('menu');
    expect(gear().getAttribute('aria-expanded')).toBe('false');
    expect(menu()).toBeNull();
  });

  it('asks the shell to open when the gear is pressed', () => {
    draw(collapsed);
    act(() => gear().click());
    expect(prefs.setSettingsOpen).toHaveBeenCalledWith(true);
  });

  it('offers the four languages in their own names and the three themes', () => {
    draw(collapsed, true);
    expect(menu()).not.toBeNull();
    const labels = items().map((item) => item.textContent);
    expect(labels.slice(0, 4)).toEqual(['English', '中文', '日本語', '한국어']);
    expect(labels.slice(4)).toEqual(['Dark', 'Light', 'System']);
  });

  it('marks what is chosen now', () => {
    prefs.locale = 'ko';
    prefs.theme = 'system';
    draw(collapsed, true);
    expect(current()).toEqual(['한국어', 'System']);
  });

  it('puts the focus on the current choice and moves it with the arrows', () => {
    prefs.locale = 'ja';
    draw(collapsed, true);
    expect(document.activeElement).toBe(items()[2]);

    press('ArrowDown');
    expect(document.activeElement).toBe(items()[3]);
    press('ArrowDown');
    expect(document.activeElement).toBe(items()[4]);
    press('ArrowUp');
    expect(document.activeElement).toBe(items()[3]);
    press('End');
    expect(document.activeElement).toBe(items()[6]);
    press('Home');
    expect(document.activeElement).toBe(items()[0]);
  });

  it('closes on Escape and hands the focus back to the gear', () => {
    draw(collapsed, true);
    press('Escape');
    expect(prefs.setSettingsOpen).toHaveBeenCalledWith(false);
    expect(document.activeElement).toBe(gear());
  });

  it('applies a choice at once and closes', () => {
    draw(collapsed, true);
    act(() => items()[3].click());
    expect(prefs.setPreferences).toHaveBeenCalledWith({ locale: 'ko' });
    expect(prefs.setSettingsOpen).toHaveBeenCalledWith(false);

    prefs.setPreferences.mockReset();
    act(() => items()[6].click());
    expect(prefs.setPreferences).toHaveBeenCalledWith({ theme: 'system' });
  });
});
