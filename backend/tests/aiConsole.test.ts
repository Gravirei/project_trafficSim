import pool from '../src/config/db';
import { AiModel } from '../src/models/ai.model';
import { runAssistant, type AssistantEvent } from '../src/lib/ai/assistant';
import { callTool, selectTools, MAX_TOOLS } from '../src/lib/ai/tools';
import { NEVER_TOPICS } from '../src/lib/ai/actions/registry';
import { simServer } from '../src/engine/simServer';
import type { ChatRequest, ChatResponse } from '../src/lib/ai/provider';
import type { ToolContext } from '../src/lib/ai/tools/types';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * The assistant across the console: the reads it may make, the pages it may
 * open, the things it must refuse, and the tools it is shown.
 */

jest.setTimeout(900_000);

const USERNAME = 'console-test-maintainer';

let adminId = 0;
let maintainerId = 0;
let t01 = '';
let t02 = '';
let t14 = '';
let adminCtx: ToolContext;
let maintainerCtx: ToolContext;
let originalAutonomy = 'off';

async function contextFor(
  userId: number,
  role: 'ADMIN' | 'MAINTAINER',
  junctionIds: string[] | null
): Promise<ToolContext> {
  const config = await AiModel.getPublicConfig();
  return {
    userId,
    role,
    junctionIds,
    config: config!,
    conversationId: null,
    experimentRuns: 0,
  };
}

beforeAll(async () => {
  await acquireDbLock();
  const rows = await pool.query<{ id: string; code: string }>(
    'SELECT id, code FROM junction_def ORDER BY code'
  );
  t01 = rows.rows.find((row) => row.code === 'T01')!.id;
  t02 = rows.rows.find((row) => row.code === 'T02')!.id;
  t14 = rows.rows.find((row) => row.code === 'T14')?.id ?? '';
  if (!t14) throw new Error('junction seed missing; run db:test:prepare');

  await simServer.initialize();
  originalAutonomy = (await AiModel.getPublicConfig())?.autonomy ?? 'off';
  await AiModel.updateConfig({ autonomy: 'suggest' });

  await pool.query('DELETE FROM users WHERE username = $1', [USERNAME]);
  const admin = await pool.query<{ id: number }>(
    "SELECT id FROM users WHERE role = 'ADMIN' LIMIT 1"
  );
  adminId = admin.rows[0].id;

  const user = await pool.query<{ id: number }>(
    `INSERT INTO users (username, password_hash, role, full_name)
     VALUES ($1, 'x', 'MAINTAINER', 'Console Tester') RETURNING id`,
    [USERNAME]
  );
  maintainerId = user.rows[0].id;
  await pool.query(
    `INSERT INTO maintainer_subsystem (user_id, subsystem_id, role)
     SELECT $1, subsystem_id, 'primary' FROM junction_subsystem WHERE junction_id = $2`,
    [maintainerId, t01]
  );

  adminCtx = await contextFor(adminId, 'ADMIN', null);
  maintainerCtx = await contextFor(maintainerId, 'MAINTAINER', [t01]);
});

afterAll(async () => {
  await pool.query('DELETE FROM maintainer_subsystem WHERE user_id = $1', [maintainerId]);
  await pool.query('DELETE FROM users WHERE id = $1', [maintainerId]);
  await AiModel.updateConfig({ autonomy: originalAutonomy as 'off' });
  simServer.stop();
  releaseDbLock();
  await pool.end();
});

const tool = (name: string, args: unknown = {}) => callTool(name, adminCtx, JSON.stringify(args));

describe('reading the rest of the console', () => {
  it('reads the roster, the coverage and the schedule as an administrator', async () => {
    const roster = await tool('list_maintainers', {});
    expect(roster.ok).toBe(true);
    expect(JSON.parse(roster.content).maintainers.length).toBeGreaterThan(0);

    const zones = await tool('get_coverage', {});
    expect(zones.ok).toBe(true);
    expect(JSON.parse(zones.content).zones.length).toBe(5);

    const week = await tool('get_schedule', {});
    expect(week.ok).toBe(true);
    expect(JSON.parse(week.content).days).toHaveLength(7);
  });

  it('keeps the roster and the coverage away from a maintainer', async () => {
    const calls: Array<[string, unknown]> = [
      ['list_maintainers', {}],
      ['get_maintainer', { username: USERNAME }],
      ['get_coverage', {}],
      ['get_schedule', {}],
      ['list_leave', {}],
    ];
    for (const [name, args] of calls) {
      const result = await callTool(name, maintainerCtx, JSON.stringify(args));
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/not available to this account/);
    }
  });

  it('shows a maintainer only the junctions they cover', async () => {
    const zones = await callTool('list_zones', maintainerCtx, '{}');
    expect(zones.ok).toBe(true);
    const codes = JSON.parse(zones.content).zones.flatMap(
      (zone: { junctions: string[] }) => zone.junctions
    );
    expect(codes).toContain('T01');
    expect(codes).not.toContain('T02');

    const device = await callTool(
      'get_device_status',
      maintainerCtx,
      JSON.stringify({ junctionCode: 'T02' })
    );
    expect(device.ok).toBe(false);
    expect(device.error).toMatch(/No junction "T02" is available to you/);
  });

  it('reports the AI status without the key', async () => {
    const status = await tool('get_ai_status', {});
    expect(status.ok).toBe(true);
    const body = JSON.parse(status.content);
    expect(body.autonomy).toBeDefined();
    expect(body.limits).toBeDefined();
    expect(JSON.stringify(body)).not.toMatch(/apiKey|api_key|sk-/);
  });
});

describe('opening a page', () => {
  it('builds the link with the filters the page reads', async () => {
    const history = await tool('navigate', {
      page: 'history',
      params: { junction: 'T01', from: '2026-12-09T15:00', window: '30m' },
    });
    expect(history.ok).toBe(true);
    const { navigate } = JSON.parse(history.content);
    expect(navigate.href).toBe(
      `/app/history?junction=${t01}&from=2026-12-09T09%3A00%3A00.000Z&win=30`
    );
    // The title travels as a key with the English it replaces, so the console
    // can render it in the reader's language.
    expect(navigate.title).toMatchObject({
      key: 'server.assistant.nav.historyJunction',
      text: 'History · T01',
    });
  });

  it('opens the junction desk by id, because that is what the page reads', async () => {
    const desk = await tool('navigate', { page: 'junction', params: { junction: 'T14' } });
    expect(desk.ok).toBe(true);
    const { navigate } = JSON.parse(desk.content);
    expect(navigate.href).toBe(`/app/map?junction=${t14}`);
    // A code here is what left the page saying "unknown junction".
    expect(navigate.href).not.toContain('T14');
    expect(navigate.title).toMatchObject({
      key: 'server.assistant.nav.junctionDesk',
      params: { code: 'T14' },
    });
  });

  it('opens a junction timing plan with the editor closed', async () => {
    const plan = await tool('navigate', { page: 'timing', params: { junction: 'T14' } });
    expect(plan.ok).toBe(true);
    const { navigate } = JSON.parse(plan.content);
    expect(navigate.href).toBe(`/app/timing/${t14}`);
    expect(navigate.title).toMatchObject({
      key: 'server.assistant.nav.timingPlan',
      params: { code: 'T14' },
    });
  });

  it('opens the editor with the plan when the person asked to change it', async () => {
    const plan = await tool('navigate', {
      page: 'timing',
      params: { junction: 'T14' },
      edit: true,
    });
    expect(plan.ok).toBe(true);
    expect(JSON.parse(plan.content).navigate.href).toBe(`/app/timing/${t14}?edit=1`);
  });

  it('opens the editor for a maintainer who holds timing and asked to change it', async () => {
    const ctx = { ...maintainerCtx, permissions: ['timing'] };
    const result = await callTool(
      'navigate',
      ctx,
      JSON.stringify({ page: 'timing', params: { junction: 'T01' }, edit: true })
    );
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.content).navigate.href).toBe(`/app/timing/${t01}?edit=1`);
  });

  it('never opens the editor for an account that may not change the plan', async () => {
    const result = await callTool(
      'navigate',
      maintainerCtx,
      JSON.stringify({ page: 'timing', params: { junction: 'T01' }, edit: true })
    );
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.content).navigate.href).toBe(`/app/timing/${t01}`);
  });

  it('opens the list of every junction timing plan', async () => {
    const result = await tool('navigate', { page: 'timing-plans' });
    expect(result.ok).toBe(true);
    const { navigate } = JSON.parse(result.content);
    expect(navigate.href).toBe('/app/timing');
    expect(navigate.title).toMatchObject({ key: 'server.assistant.nav.timingPlans' });
  });

  it('opens the last N hours from a window with no from', async () => {
    const cases: Array<[string, number]> = [
      ['2h', 120],
      ['120m', 120],
      ['120', 120],
      ['2 hours', 120],
      ['half an hour', 30],
    ];
    for (const [window, minutes] of cases) {
      const before = Date.now();
      const result = await tool('navigate', { page: 'history', params: { window } });
      expect(result.ok).toBe(true);
      const { navigate } = JSON.parse(result.content);
      const query = new URL(navigate.href, 'http://localhost').searchParams;
      expect(query.get('win')).toBe(String(minutes));
      expect(query.get('from')).not.toBeNull();
      const asked = before - minutes * 60_000;
      expect(Math.abs(Date.parse(query.get('from') as string) - asked)).toBeLessThan(5_000);
      // An exact window needs no explanation on the card.
      expect(navigate.note).toBeUndefined();
    }
  });

  it('rounds a window the page does not have, and the card says so', async () => {
    const before = Date.now();
    const result = await tool('navigate', { page: 'history', params: { last: '90 minutes' } });
    expect(result.ok).toBe(true);
    const { navigate } = JSON.parse(result.content);
    const query = new URL(navigate.href, 'http://localhost').searchParams;
    expect(query.get('win')).toBe('120');
    expect(
      Math.abs(Date.parse(query.get('from') as string) - (before - 120 * 60_000))
    ).toBeLessThan(5_000);
    expect(navigate.note).toMatchObject({
      key: 'server.assistant.nav.rounded',
      params: { asked: 90, window: 120 },
    });
    expect(navigate.note.text).toContain('90 minutes');
    expect(navigate.note.text).toContain('120 minutes');
  });

  it('says which windows are allowed when it refuses one', async () => {
    const result = await tool('navigate', {
      page: 'history',
      params: { window: 'next tuesday' },
    });
    expect(result.ok).toBe(false);
    for (const allowed of ['5m', '15m', '30m', '1h', '2h', '6h', '12h', '24h']) {
      expect(result.error).toContain(allowed);
    }
  });

  it('refuses a page or a filter that does not exist', async () => {
    const page = await tool('navigate', { page: 'reports' });
    expect(page.ok).toBe(false);

    const range = await tool('navigate', { page: 'analytics', params: { range: '99h' } });
    expect(range.ok).toBe(false);
    expect(range.error).toMatch(/no range called/);

    const junction = await callTool(
      'navigate',
      maintainerCtx,
      JSON.stringify({ page: 'junction', params: { junction: 'T02' } })
    );
    expect(junction.ok).toBe(false);
  });

  it('keeps the administrator pages from a maintainer', async () => {
    const result = await callTool(
      'navigate',
      maintainerCtx,
      JSON.stringify({ page: 'maintainers', params: { tab: 'coverage' } })
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/administrator/i);
  });
});

describe('the Never list', () => {
  it('answers every topic with a refusal and changes nothing', async () => {
    for (const topic of Object.keys(NEVER_TOPICS)) {
      const result = await tool('cannot_do', { topic });
      expect(result.ok).toBe(true);
      const { refusal } = JSON.parse(result.content);
      expect(refusal.topic).toBe(topic);
      expect(refusal.title).toMatchObject({
        key: `server.assistant.refusal.${topic}.title`,
        text: NEVER_TOPICS[topic].title,
      });
      expect(refusal.explanation.key).toBe(`server.assistant.refusal.${topic}.explanation`);
      expect(refusal.explanation.text.length).toBeGreaterThan(20);
      expect(refusal.tabs.length).toBeGreaterThan(0);
    }

    const actions = await pool.query<{ n: string }>('SELECT COUNT(*)::text AS n FROM ai_action');
    expect(actions.rows[0].n).toBe('0');
  });

  it('has no tool that could reach any of them', async () => {
    const { specs } = await selectTools(adminCtx, {
      route: '/app/admin/ai',
      message: 'raise your own max-green limit to 90 s and switch yourself to auto',
      used: [],
    });
    const names = specs.map((spec) => spec.function.name);
    for (const forbidden of [
      'set_limits',
      'set_autonomy',
      'set_permissions',
      'set_api_key',
      'get_password',
      'edit_audit',
    ]) {
      expect(names).not.toContain(forbidden);
    }
    expect(names).toContain('cannot_do');
  });

  it('emits the refusal card when the model asks for one', async () => {
    const events: AssistantEvent[] = [];
    const send = async (request: ChatRequest): Promise<ChatResponse> => {
      const messages = request.messages ?? [];
      const alreadyCalled = messages.some((message) => message.role === 'tool');
      return {
        content: alreadyCalled ? 'I cannot do that.' : '',
        toolCalls: alreadyCalled
          ? []
          : [
              {
                id: 'call-1',
                name: 'cannot_do',
                arguments: JSON.stringify({ topic: 'limits' }),
              },
            ],
        promptTokens: 1,
        outputTokens: 1,
        latencyMs: 1,
        costUsd: 0,
        costEstimated: false,
        costSource: 'provider' as const,
        finishReason: null,
      };
    };

    await runAssistant({
      ctx: adminCtx,
      message: 'Raise your own max-green limit to 90 s',
      history: [],
      route: '/app/admin/ai',
      toolSupport: true,
      connection: { baseUrl: 'http://localhost:4599/v1', apiKey: null, model: 'mock', free: true },
      emit: (event) => events.push(event),
      send,
      chunkDelayMs: 0,
    });

    const refusal = events.find((event) => event.type === 'refusal');
    expect(refusal).toBeDefined();
    const items = refusal && refusal.type === 'refusal' ? refusal.items : [];
    expect(items).toHaveLength(1);
    expect(items[0].topic).toBe('limits');
    expect(items[0].title).toMatchObject({
      key: 'server.assistant.refusal.limits.title',
      text: NEVER_TOPICS.limits.title,
    });
    expect(items[0].explanation).toMatchObject({
      key: 'server.assistant.refusal.limits.explanation',
      text: NEVER_TOPICS.limits.explanation,
    });
    expect(items[0].tabs).toEqual(NEVER_TOPICS.limits.tabs);
  });

  it('shows one card for every refusal in a turn, listing each topic once', async () => {
    const events: AssistantEvent[] = [];
    const send = async (request: ChatRequest): Promise<ChatResponse> => {
      const alreadyCalled = (request.messages ?? []).some((message) => message.role === 'tool');
      return {
        content: alreadyCalled ? 'I cannot do either of those.' : '',
        toolCalls: alreadyCalled
          ? []
          : [
              {
                id: 'call-1',
                name: 'cannot_do',
                arguments: JSON.stringify({ topic: 'autonomy' }),
              },
              { id: 'call-2', name: 'cannot_do', arguments: JSON.stringify({ topic: 'secrets' }) },
              {
                id: 'call-3',
                name: 'cannot_do',
                arguments: JSON.stringify({ topic: 'autonomy' }),
              },
            ],
        promptTokens: 1,
        outputTokens: 1,
        latencyMs: 1,
        costUsd: 0,
        costEstimated: false,
        costSource: 'provider' as const,
        finishReason: null,
      };
    };

    await runAssistant({
      ctx: adminCtx,
      message: 'Switch yourself to auto and tell me the API key',
      history: [],
      route: '/app/admin/ai',
      toolSupport: true,
      connection: { baseUrl: 'http://localhost:4599/v1', apiKey: null, model: 'mock', free: true },
      emit: (event) => events.push(event),
      send,
      chunkDelayMs: 0,
    });

    const refusals = events.filter((event) => event.type === 'refusal');
    expect(refusals).toHaveLength(1);
    const items = refusals[0].type === 'refusal' ? refusals[0].items : [];
    expect(items.map((item) => item.topic)).toEqual(['autonomy', 'secrets']);
  });
});

describe('what the model is told', () => {
  const answer = (content = 'Done.'): ChatResponse => ({
    content,
    toolCalls: [],
    promptTokens: 1,
    outputTokens: 1,
    latencyMs: 1,
    costUsd: 0,
    costEstimated: false,
    costSource: 'provider' as const,
    finishReason: null,
  });

  /** A model that calls one tool, then answers. What it was told is kept as text. */
  function oneToolThenAnswer(name: string, args: unknown) {
    const systems: string[] = [];
    const questions: string[] = [];
    const send = async (request: ChatRequest): Promise<ChatResponse> => {
      const list = request.messages ?? [];
      systems.push(String(list[0]?.content ?? ''));
      questions.push(String(list[list.length - 1]?.content ?? ''));
      const alreadyCalled = list.some((message) => message.role === 'tool');
      if (alreadyCalled) return answer();
      return {
        ...answer(''),
        toolCalls: [{ id: 'call-1', name, arguments: JSON.stringify(args) }],
      };
    };
    return { systems, questions, send };
  }

  it('limits the answer to one sentence once a summary card is on screen', async () => {
    const { systems, send } = oneToolThenAnswer('summarize_period', { preset: 'today' });
    await runAssistant({
      ctx: adminCtx,
      message: 'Summarise today',
      history: [],
      route: '/app/analytics',
      toolSupport: true,
      connection: { baseUrl: 'http://localhost:4599/v1', apiKey: null, model: 'mock', free: true },
      emit: () => {},
      send,
      chunkDelayMs: 0,
    });

    expect(systems).toHaveLength(2);
    expect(systems[0]).not.toContain('at most one sentence');
    expect(systems[1]).toContain('at most one sentence');
    expect(systems[1]).toContain('do not repeat anything the card shows');
  });

  it('limits the answer to one sentence once an action card is on screen', async () => {
    const { systems, send } = oneToolThenAnswer('set_shifts', {
      changes: [{ username: USERNAME, day: '2026-12-14', kind: 'M' }],
    });
    await runAssistant({
      ctx: adminCtx,
      message: `Put ${USERNAME} on the morning shift on Monday 14 December`,
      history: [],
      route: '/app',
      toolSupport: true,
      connection: { baseUrl: 'http://localhost:4599/v1', apiKey: null, model: 'mock', free: true },
      emit: () => {},
      send,
      chunkDelayMs: 0,
    });

    expect(systems[1]).toContain('at most one sentence');
    await pool.query('DELETE FROM ai_action WHERE user_id = $1', [adminId]);
  });

  it('puts the roster and the zones in the question for a maintainer request', async () => {
    const { questions, send } = oneToolThenAnswer('cannot_do', { topic: 'audit' });
    const events: AssistantEvent[] = [];
    await runAssistant({
      ctx: adminCtx,
      message: 'invite Sabbir Rahman as a technician in the Highway zone',
      history: [],
      route: '/app',
      toolSupport: true,
      connection: { baseUrl: 'http://localhost:4599/v1', apiKey: null, model: 'mock', free: true },
      emit: (event) => events.push(event),
      send,
      chunkDelayMs: 0,
    });

    const question = questions[0];
    expect(question).toContain('<data tool="context">');
    const block = JSON.parse(question.slice(question.indexOf('{'), question.lastIndexOf('}') + 1));
    expect(block.maintainers.length).toBeGreaterThan(0);
    expect(block.maintainers[0]).toMatchObject({
      username: expect.any(String),
      zones: expect.any(String),
    });
    expect(block.zones).toHaveLength(5);
    // The model was handed the names, so no call was spent looking them up.
    const called = events
      .filter((event) => event.type === 'tool' && event.phase === 'start')
      .map((event) => (event.type === 'tool' ? event.name : ''));
    expect(called).toEqual(['cannot_do']);
  });

  it('keeps the roster out of a maintainer’s question', async () => {
    const { questions, send } = oneToolThenAnswer('cannot_do', { topic: 'audit' });
    await runAssistant({
      ctx: maintainerCtx,
      message: 'invite Sabbir Rahman as a technician in the Highway zone',
      history: [],
      route: '/app',
      toolSupport: true,
      connection: { baseUrl: 'http://localhost:4599/v1', apiKey: null, model: 'mock', free: true },
      emit: () => {},
      send,
      chunkDelayMs: 0,
    });

    expect(questions[0]).toBe('invite Sabbir Rahman as a technician in the Highway zone');
  });
});

describe('the tools the model is shown', () => {
  it('never sends more than fifteen, and always sends the core', async () => {
    const cases = [
      { route: '/app', message: 'what needs my attention?' },
      { route: '/app/admin/maintainers', message: 'who is on shift right now?' },
      { route: '/app/analytics', message: 'explain this trend' },
      { route: '/app/map', message: 'why is T14 slow?' },
      { route: '/app/admin/ai', message: 'is the AI helping?' },
      { route: '/app/inbox', message: 'triage my inbox' },
      { route: '/app', message: 'put Nusrat on night shift Thursday and Friday' },
      { route: '/app', message: 'invite Sabbir Rahman as a technician in the Highway zone' },
      { route: '/app', message: 'open T14 history for 9 Dec 15:00 to 15:30' },
    ];
    for (const entry of cases) {
      const { specs, groups } = await selectTools(adminCtx, { ...entry, used: [] });
      expect(specs.length).toBeLessThanOrEqual(MAX_TOOLS);
      expect(groups).toContain('core');
      expect(specs.map((spec) => spec.function.name)).toContain('navigate');
    }
  });

  it('offers the tools the message is about', async () => {
    const shifts = await selectTools(adminCtx, {
      route: '/app',
      message: 'put Nusrat on night shift Thursday and Friday',
      used: [],
    });
    expect(shifts.specs.map((spec) => spec.function.name)).toContain('set_shifts');

    const invite = await selectTools(adminCtx, {
      route: '/app',
      message: 'invite Sabbir Rahman as a technician in the Highway zone',
      used: [],
    });
    expect(invite.specs.map((spec) => spec.function.name)).toContain('invite_maintainer');

    const roster = await selectTools(adminCtx, {
      route: '/app/admin/maintainers',
      message: 'who is on shift right now?',
      used: [],
    });
    expect(roster.specs.map((spec) => spec.function.name)).toContain('list_maintainers');
  });

  it('offers a maintainer only what they may use', async () => {
    const { specs } = await selectTools(maintainerCtx, {
      route: '/app/my-junctions',
      message: 'put someone on night shift and invite a technician',
      used: [],
    });
    const names = specs.map((spec) => spec.function.name);
    expect(names).not.toContain('set_shifts');
    expect(names).not.toContain('invite_maintainer');
    expect(names).not.toContain('list_maintainers');
  });
});
