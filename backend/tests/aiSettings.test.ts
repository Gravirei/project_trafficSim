import pool from '../src/config/db';
import { AiModel } from '../src/models/ai.model';
import { runAssistant, type AssistantEvent } from '../src/lib/ai/assistant';
import { callTool, selectTools, MAX_TOOLS } from '../src/lib/ai/tools';
import type { ChatRequest, ChatResponse } from '../src/lib/ai/provider';
import type { ToolContext } from '../src/lib/ai/tools/types';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * The reader's own language and theme, which the assistant may change outright
 * because they touch nobody else and one press takes them back.
 */

jest.setTimeout(900_000);

const USERNAME = 'settings-test-maintainer';

let adminCtx: ToolContext;
let maintainerCtx: ToolContext;

async function contextFor(userId: number, role: 'ADMIN' | 'MAINTAINER'): Promise<ToolContext> {
  const config = await AiModel.getPublicConfig();
  return {
    userId,
    role,
    junctionIds: role === 'ADMIN' ? null : [],
    config: config!,
    conversationId: null,
    experimentRuns: 0,
    locale: 'en',
    theme: 'dark',
  };
}

beforeAll(async () => {
  await acquireDbLock();
  await pool.query('DELETE FROM users WHERE username = $1', [USERNAME]);
  const admin = await pool.query<{ id: number }>(
    "SELECT id FROM users WHERE role = 'ADMIN' LIMIT 1"
  );
  const user = await pool.query<{ id: number }>(
    `INSERT INTO users (username, password_hash, role, full_name)
     VALUES ($1, 'x', 'MAINTAINER', 'Settings Tester') RETURNING id`,
    [USERNAME]
  );
  adminCtx = await contextFor(admin.rows[0].id, 'ADMIN');
  maintainerCtx = await contextFor(user.rows[0].id, 'MAINTAINER');
  // Nothing in this suite may leave a preference behind on a shared account.
  await pool.query('UPDATE users SET locale = NULL, theme = NULL WHERE id = $1', [adminCtx.userId]);
});

afterAll(async () => {
  await pool.query('DELETE FROM users WHERE username = $1', [USERNAME]);
  releaseDbLock();
  await pool.end();
});

const answer = (content = 'Done.') =>
  ({
    content,
    toolCalls: [],
    costUsd: 0,
    promptTokens: 1,
    outputTokens: 1,
    latencyMs: 1,
    costEstimated: false,
    costSource: 'provider' as const,
    finishReason: null,
  }) satisfies ChatResponse;

/** A model that calls one tool, then answers. */
function oneToolThenAnswer(name: string, args: unknown) {
  return async (request: ChatRequest): Promise<ChatResponse> => {
    const list = request.messages ?? [];
    if (list.some((message) => message.role === 'tool')) return answer();
    return { ...answer(''), toolCalls: [{ id: 'call-1', name, arguments: JSON.stringify(args) }] };
  };
}

describe('showing the options', () => {
  it('builds the card with the languages in their own names', async () => {
    const result = await callTool('show_preferences', adminCtx, '{}');
    expect(result.ok).toBe(true);
    expect(result.card).toBeDefined();
    expect(result.card!.type).toBe('preferences');

    const payload = result.card!.payload as {
      languages: Array<{ code: string; nativeName: string }>;
      themes: string[];
      current: { locale: string; theme: string };
    };
    expect(payload.languages).toEqual([
      { code: 'en', nativeName: 'English' },
      { code: 'ja', nativeName: '日本語' },
      { code: 'zh', nativeName: '中文' },
      { code: 'ko', nativeName: '한국어' },
    ]);
    expect(payload.themes).toEqual(['dark', 'light', 'system']);
    expect(payload.current).toEqual({ locale: 'en', theme: 'dark' });
  });

  it('reports what the reader is looking at, not only what was saved', async () => {
    const result = await callTool(
      'show_preferences',
      { ...adminCtx, locale: 'ko', theme: 'light' },
      '{}'
    );
    const payload = result.card!.payload as { current: { locale: string; theme: string } };
    expect(payload.current).toEqual({ locale: 'ko', theme: 'light' });
  });

  it('is offered to a maintainer as well', async () => {
    const result = await callTool('show_preferences', maintainerCtx, '{}');
    expect(result.ok).toBe(true);
  });
});

describe('changing them', () => {
  it('emits the change and writes nothing itself', async () => {
    const events: AssistantEvent[] = [];
    await runAssistant({
      ctx: adminCtx,
      message: 'switch to Korean and dark mode',
      history: [],
      route: '/app',
      toolSupport: true,
      connection: { baseUrl: 'http://localhost:4599/v1', apiKey: null, model: 'mock', free: true },
      emit: (event) => events.push(event),
      send: oneToolThenAnswer('set_preferences', { language: 'ko', theme: 'dark' }),
      chunkDelayMs: 0,
    });

    const change = events.find((event) => event.type === 'preferences');
    expect(change).toEqual({ type: 'preferences', locale: 'ko', theme: 'dark' });

    // The client applies it and saves it, so the account must be untouched here.
    const saved = await pool.query<{ locale: string | null; theme: string | null }>(
      'SELECT locale, theme FROM users WHERE id = $1',
      [adminCtx.userId]
    );
    expect(saved.rows[0]).toEqual({ locale: null, theme: null });
  });

  it('sends only what was asked for', async () => {
    const events: AssistantEvent[] = [];
    await runAssistant({
      ctx: adminCtx,
      message: '日本語に戻して',
      history: [],
      route: '/app',
      toolSupport: true,
      connection: { baseUrl: 'http://localhost:4599/v1', apiKey: null, model: 'mock', free: true },
      emit: (event) => events.push(event),
      send: oneToolThenAnswer('set_preferences', { language: 'ja' }),
      chunkDelayMs: 0,
    });

    expect(events.find((event) => event.type === 'preferences')).toEqual({
      type: 'preferences',
      locale: 'ja',
    });
  });

  it('refuses a language or a theme it does not have', async () => {
    for (const args of [
      { language: 'fr' },
      { theme: 'sepia' },
      { language: 'ko', userId: 1 },
      {},
    ]) {
      const result = await callTool('set_preferences', adminCtx, JSON.stringify(args));
      expect(result.ok).toBe(false);
      expect(result.preferences).toBeUndefined();
    }
  });
});

describe('the tools the model is shown', () => {
  it('offers the settings tools in every language the console speaks', async () => {
    const messages = [
      'switch to Korean and dark mode',
      '한국어로 바꿔줘',
      '日本語にして',
      '改成中文',
      'use dark mode',
      'what languages are there?',
    ];
    for (const message of messages) {
      const { specs, groups } = await selectTools(adminCtx, {
        route: '/app',
        message,
        used: [],
      });
      const names = specs.map((spec) => spec.function.name);
      expect(specs.length).toBeLessThanOrEqual(MAX_TOOLS);
      expect(groups).toContain('settings');
      expect(names).toContain('show_preferences');
      expect(names).toContain('set_preferences');
    }
  });

  it('offers them to a maintainer too', async () => {
    const { groups } = await selectTools(maintainerCtx, {
      route: '/app/my-junctions',
      message: '테마를 다크로 바꿔줘',
      used: [],
    });
    expect(groups).toContain('settings');
  });

  it('opens the sidebar menu when there is no settings page to open', async () => {
    const events: AssistantEvent[] = [];
    await runAssistant({
      ctx: adminCtx,
      message: 'open settings',
      history: [],
      route: '/app',
      toolSupport: true,
      connection: { baseUrl: 'http://localhost:4599/v1', apiKey: null, model: 'mock', free: true },
      emit: (event) => events.push(event),
      send: oneToolThenAnswer('navigate', { page: 'settings', params: {} }),
      chunkDelayMs: 0,
    });

    expect(events.some((event) => event.type === 'open-settings')).toBe(true);
    // No page card: there is no page to follow.
    expect(events.some((event) => event.type === 'navigate')).toBe(false);
  });
});
