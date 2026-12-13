import { describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import ja from '@/messages/ja.json';
import ko from '@/messages/ko.json';
import zh from '@/messages/zh.json';

/**
 * The controller's line when a phase starts, in the reader's language. The API
 * sends the parts of the phase — the approaches it serves and the turns it
 * gives — never the English name stored with the junction.
 */

type Messages = Record<string, unknown>;

const state = { messages: en as Messages, locale: 'en' };

vi.mock('next-intl', () => ({
  useLocale: () => state.locale,
  useTranslations: (namespace?: string) => {
    const path = (key: string): string => (namespace ? `${namespace}.${key}` : key);
    const at = (key: string): unknown =>
      key
        .split('.')
        .reduce<unknown>((node, part) => (node as Messages | undefined)?.[part], state.messages);
    const translate = (key: string, params?: Record<string, string | number>): string => {
      const raw = at(path(key));
      if (typeof raw !== 'string') throw new Error(`missing ${path(key)}`);
      return raw.replace(/\{(\w+)\}/g, (whole: string, name: string) =>
        params?.[name] === undefined ? whole : String(params[name])
      );
    };
    return Object.assign(translate, {
      has: (key: string) => at(path(key)) !== undefined,
      raw: (key: string) => at(path(key)),
    });
  },
}));

const { useServerText } = await import('./serverText');

/** The hook, called outside a render because next-intl is mocked as plain functions. */
function renderIn(locale: string, messages: Messages) {
  state.locale = locale;
  state.messages = messages;
  return useServerText(); // eslint-disable-line react-hooks/rules-of-hooks
}

const LINE = {
  key: 'server.controller.phaseLine',
  params: { phase: 1, green: 14, legs: 'NE', turns: 'T' },
  text: 'PHASE 1 — NE THROUGH · GREEN 14S',
};

describe('the controller line when a phase starts', () => {
  it('reads in English', () => {
    expect(renderIn('en', en as Messages)(LINE)).toBe('PHASE 1 — NE · through · GREEN 14S');
  });

  it('reads in Chinese', () => {
    expect(renderIn('zh', zh as Messages)(LINE)).toBe('相位 1 — 东北 直行 · 绿灯 14 秒');
  });

  it('reads in Japanese', () => {
    expect(renderIn('ja', ja as Messages)(LINE)).toBe('現示 1 — 北東 · 直進 · 青 14 秒');
  });

  it('reads in Korean', () => {
    expect(renderIn('ko', ko as Messages)(LINE)).toBe('현시 1 — 북동 · 직진 · 녹색 14초');
  });
});
