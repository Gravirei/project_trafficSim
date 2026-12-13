import fs from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import { HISTORY_WINDOW_MINUTES } from '../../../../backend/src/lib/history/windows';
import { HistoryView } from './HistoryView';
import { WINDOW_MINUTES, WINDOWS } from './historyWindows';

/**
 * The windows the page offers are its own list, and the backend's canonical
 * one. A supported `?win=` is honoured: the page used to fall back to fifteen
 * minutes for anything it did not itself list, which threw away a window the
 * assistant had every right to ask for.
 *
 * The markup is rendered with the app's own react-dom, as the other card tests
 * do: the workspace hoists a second copy of React, which a renderer from there
 * cannot share with these components. No effect runs in a static render, so
 * nothing is fetched; the window selector is drawn from the URL alone.
 */

/** The query the mocked router reports; each render sets it. */
const query = vi.hoisted(() => ({ value: 'win=15' }));

vi.mock('next/navigation', () => ({
  usePathname: () => '/app/history',
  useRouter: () => ({ replace: () => {}, push: () => {}, back: () => {} }),
  useSearchParams: () => new URLSearchParams(query.value),
}));

vi.mock('@/components/auth/SessionProvider', () => ({
  useSession: () => ({ api: {}, status: 'anonymous' }),
}));

vi.mock('@/components/charts/ChartCanvas', () => ({
  ChartCanvas: () => null,
}));

vi.mock('next-intl', async () => {
  const { default: messages } = await import('@/messages/en.json');
  const nodeFs = await import('node:fs');
  const nodePath = await import('node:path');
  // The window labels live in a part until they are merged into the locale
  // files, so the render reads them from wherever they are today.
  const parts = nodePath.resolve(process.cwd(), 'src/messages/parts/history-windows.en.json');
  const extra = nodeFs.existsSync(parts) ? JSON.parse(nodeFs.readFileSync(parts, 'utf8')) : {};
  const table: Record<string, unknown> = {
    ...(messages as Record<string, unknown>),
    history: { ...messages.history, ...(extra.history ?? {}) },
  };
  const at = (key: string): unknown =>
    key
      .split('.')
      .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], table);
  const lookup = (key: string): string => {
    const value = at(key);
    return typeof value === 'string' ? value : key;
  };
  return {
    useLocale: () => 'en',
    useTranslations: (namespace?: string) => {
      const path = (key: string): string => (namespace ? `${namespace}.${key}` : key);
      const translate = (key: string, params?: Record<string, string | number>): string =>
        lookup(path(key)).replace(/\{(\w+)\}/g, (whole: string, name: string) => {
          const value = params?.[name];
          return value === undefined ? whole : String(value);
        });
      return Object.assign(translate, {
        has: (key: string) => at(path(key)) !== undefined,
        raw: (key: string) => at(path(key)),
      });
    },
    useFormatter: () => ({
      number: (value: number, options?: Intl.NumberFormatOptions) =>
        new Intl.NumberFormat('en', options).format(value),
      dateTime: (value: Date, options?: Intl.DateTimeFormatOptions) =>
        new Intl.DateTimeFormat('en', options).format(value),
    }),
  };
});

/** The English message a key names, from the locale file and the parts. */
function english(key: string): string {
  const parts = path.resolve(process.cwd(), 'src/messages/parts/history-windows.en.json');
  const extra = fs.existsSync(parts) ? JSON.parse(fs.readFileSync(parts, 'utf8')) : {};
  const table: Record<string, unknown> = {
    ...(en as Record<string, unknown>),
    history: { ...en.history, ...(extra.history ?? {}) },
  };
  const value = key
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], table);
  return typeof value === 'string' ? value : key;
}

/** Whether the selector button carrying `label` is the pressed one. */
function pressed(html: string, label: string): boolean | undefined {
  const buttons = [...html.matchAll(/<button[^>]*aria-pressed="(true|false)"[^>]*>([^<]*)</g)];
  const hit = buttons.find(([, , text]) => text.trim() === label);
  return hit ? hit[1] === 'true' : undefined;
}

const render = (search: string): string => {
  query.value = search;
  return renderToStaticMarkup(<HistoryView />);
};

describe('the windows the page offers', () => {
  it('are the ones the backend offers', () => {
    expect([...WINDOW_MINUTES]).toEqual([...HISTORY_WINDOW_MINUTES]);
  });

  it('are every one of them, labelled from the message files', () => {
    expect(WINDOWS.map((option) => option.key)).toEqual([...HISTORY_WINDOW_MINUTES]);
    expect(WINDOWS.map((option) => option.labelKey)).toEqual(
      HISTORY_WINDOW_MINUTES.map((minutes) => `window.${minutes}`)
    );
  });
});

describe('a window in ?win=', () => {
  it('is honoured when the page offers it', () => {
    const html = render('win=120');

    expect(pressed(html, english('history.window.120'))).toBe(true);
    expect(pressed(html, english('history.window.15'))).toBe(false);
  });

  it('is honoured at every length the page offers', () => {
    for (const minutes of HISTORY_WINDOW_MINUTES) {
      const html = render(`win=${minutes}`);

      expect(pressed(html, english(`history.window.${minutes}`))).toBe(true);
    }
  });

  it('falls back only for a window nobody offers', () => {
    const html = render('win=45');

    expect(pressed(html, english('history.window.15'))).toBe(true);
    expect(pressed(html, english('history.window.120'))).toBe(false);
  });

  it('falls back when the parameter is missing or is not a number', () => {
    expect(pressed(render(''), english('history.window.15'))).toBe(true);
    expect(pressed(render('win=soon'), english('history.window.15'))).toBe(true);
  });
});
