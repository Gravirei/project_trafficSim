import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import pool from '../src/config/db';
import app from '../src/app';
import { env } from '../src/config/env';
import { AiModel } from '../src/models/ai.model';
import { AiChatModel } from '../src/models/aiChat.model';
import { InboxModel } from '../src/models/inbox.model';
import { PhaseTimingModel } from '../src/models/phaseTiming.model';
import { simServer } from '../src/engine/simServer';
import { DEFAULT_DEMAND, DEFAULT_DURATIONS } from '../src/engine/sim/constants';
import { SimulatedController } from '../src/engine/simulatedController';
import { toSimDef } from '../src/engine/sim/defs';
import { createSimState } from '../src/engine/sim/state';
import { step } from '../src/engine/sim/step';
import { buildInputState, reviewJunction } from '../src/lib/ai/reviewer';
import { chat } from '../src/lib/ai/provider';
import { effectiveRange, safetyCheck, validateProposal } from '../src/lib/ai/safety';
import { DEFAULT_BOUNDS, boundsFromLimits } from '../src/lib/ai/safety';
import { DEFAULT_LIMITS } from '../src/lib/ai/agentConfig';
import { callTool } from '../src/lib/ai/tools';
import type { ToolContext } from '../src/lib/ai/tools/types';
import type { AgentConfig } from '../src/models/ai.model';
import type { JunctionDef as DbJunctionDef } from '../src/models/junction.model';
import type { SimState } from '../src/engine/sim/types';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * The box the AI may tune a phase inside.
 *
 * It is the limits people set for that phase, narrowed to the AI's own bounds
 * in AI control. One function decides it, and the safety check, the reviewer's
 * prompt and the request to widen a limit all read it. A phase whose limits
 * fall outside the AI's bounds has no box at all, and the AI leaves it alone.
 */

jest.setTimeout(900_000);
process.env.REVIEW_TEST_SECONDS = '120';

jest.mock('../src/lib/ai/provider', () => ({
  chat: jest.fn(),
  ProviderError: class ProviderError extends Error {
    constructor(
      message: string,
      public readonly kind: string
    ) {
      super(message);
    }
  },
}));

const chatMock = chat as unknown as jest.Mock;

const MAINTAINER = 'ai-range-maintainer';
let adminToken = '';
let maintainerToken = '';
let maintainerId = 0;
let conversationId = '';
let junctionId = '';
let def: ReturnType<typeof toSimDef>;
let configAtStart: AgentConfig | null = null;
let planAtStart: Array<{ idx: number; green: number; minGreen: number; maxGreen: number }> = [];

const tokenFor = (id: number, username: string, role: string): string =>
  jwt.sign({ id, username, role, tv: 0 }, env.JWT_SECRET, { expiresIn: '1h' });

function stateIn(mode: 'fixed' | 'actuated' | 'manual' | 'ai'): SimState {
  const S = createSimState(def, {
    ...DEFAULT_DURATIONS,
    truck: DEFAULT_DURATIONS.truck,
    demand: [...DEFAULT_DEMAND],
    seed: 7,
  });
  S.ctl.mode = mode;
  return S;
}

/** A junction whose phases keep hitting a limit that is too tight. */
function starved(maxGreen = 6): SimState {
  const S = stateIn('ai');
  S.G.maxGreens = S.G.maxGreens.map(() => maxGreen);
  for (let t = 0; t < 180; t += 1 / 30) step(S, 1 / 30);
  return S;
}

function answerWith(proposal: Record<string, unknown>): void {
  chatMock.mockResolvedValue({
    content: JSON.stringify(proposal),
    promptTokens: 10,
    outputTokens: 10,
    latencyMs: 5,
    costUsd: 0,
    costEstimated: false,
    costSource: 'provider',
  });
}

async function ctxFor(): Promise<ToolContext> {
  const config = await AiModel.getPublicConfig();
  if (!config) throw new Error('the test database has no AI configuration');
  return {
    userId: maintainerId,
    role: 'MAINTAINER',
    junctionIds: null,
    config,
    conversationId,
    experimentRuns: 0,
  };
}

beforeAll(async () => {
  await acquireDbLock();

  const admin = await pool.query<{ id: number; username: string }>(
    "SELECT id, username FROM users WHERE role = 'ADMIN' LIMIT 1"
  );
  adminToken = tokenFor(admin.rows[0].id, admin.rows[0].username, 'ADMIN');

  const row = await pool.query<DbJunctionDef>("SELECT * FROM junction_def WHERE code = 'T14'");
  junctionId = row.rows[0].id;
  def = toSimDef(row.rows[0]);

  await pool.query('DELETE FROM users WHERE username = $1', [MAINTAINER]);
  const created = await pool.query<{ id: number }>(
    `INSERT INTO users (username, email, password_hash, role, must_change_password)
     VALUES ($1, $2, $3, 'MAINTAINER', FALSE) RETURNING id`,
    [MAINTAINER, `${MAINTAINER}@example.com`, await bcrypt.hash('irrelevant', 10)]
  );
  maintainerId = created.rows[0].id;
  await pool.query(
    `INSERT INTO maintainer_subsystem (user_id, subsystem_id)
     SELECT $1, subsystem_id FROM junction_subsystem WHERE junction_id = $2`,
    [maintainerId, junctionId]
  );
  await pool.query(
    `INSERT INTO maintainer_permission (user_id, perm)
     VALUES ($1, 'control'), ($1, 'mode'), ($1, 'timing') ON CONFLICT DO NOTHING`,
    [maintainerId]
  );
  maintainerToken = tokenFor(maintainerId, MAINTAINER, 'MAINTAINER');
  conversationId = await AiChatModel.create(maintainerId, 'range tests');

  configAtStart = await AiModel.getPublicConfig();
  await AiModel.updateConfig({
    autonomy: 'suggest',
    actionPolicy: {
      timing: 'suggest',
      prefer: 'suggest',
      wo: 'suggest',
      mode: 'suggest',
      wave: 'suggest',
      rule: 'suggest',
    },
  });
  planAtStart = (await PhaseTimingModel.list(junctionId)).map((row) => ({
    idx: row.phase_idx,
    green: row.green,
    minGreen: row.min_green,
    maxGreen: row.max_green,
  }));
  await simServer.initialize();
});

afterAll(async () => {
  if (configAtStart) {
    await AiModel.updateConfig({
      autonomy: configAtStart.autonomy,
      actionPolicy: configAtStart.actionPolicy,
      limits: configAtStart.limits,
    });
  }
  for (const row of planAtStart) {
    await PhaseTimingModel.update(junctionId, row.idx, {
      green: row.green,
      min_green: row.minGreen,
      max_green: row.maxGreen,
      ai_min_green: null,
      ai_max_green: null,
    });
  }
  await pool.query("DELETE FROM suggestion WHERE source = 'review'");
  await pool.query('DELETE FROM ai_action WHERE user_id = $1', [maintainerId]);
  await pool.query('DELETE FROM users WHERE username = $1', [MAINTAINER]);
  simServer.stop();
  releaseDbLock();
  await pool.end();
});

beforeEach(async () => {
  await pool.query("DELETE FROM suggestion WHERE source = 'review'");
  await AiModel.updateConfig({ limits: { ...DEFAULT_LIMITS } });
  chatMock.mockReset();
});

/* -------------------------------------------------------------- the box */

describe('the effective range', () => {
  it('is the limits people set, narrowed to the AI bounds', () => {
    const bounds = { ...DEFAULT_BOUNDS, minGreenFloor: 8, maxGreenCeiling: 40 };
    expect(effectiveRange({ minGreen: 5, maxGreen: 60 }, bounds)).toEqual({ min: 8, max: 40 });
    expect(effectiveRange({ minGreen: 10, maxGreen: 30 }, bounds)).toEqual({ min: 10, max: 30 });
  });

  it('is nothing when the limits fall outside the AI bounds', () => {
    const bounds = { ...DEFAULT_BOUNDS, minGreenFloor: 8, maxGreenCeiling: 40 };
    expect(effectiveRange({ minGreen: 45, maxGreen: 60 }, bounds)).toBeNull();
    expect(effectiveRange({ minGreen: 5, maxGreen: 6 }, bounds)).toBeNull();
    expect(effectiveRange({ minGreen: 30, maxGreen: 30 }, bounds)).toBeNull();
  });
});

/* --------------------------------------------------------- the safety check */

describe('what the safety check allows', () => {
  const limits = { ...DEFAULT_LIMITS, minFloor: 8, maxCeil: 40 };
  const phaseLimits = [
    { minGreen: 5, maxGreen: 60 },
    { minGreen: 45, maxGreen: 60 },
  ];

  it('holds an AI range inside the box of its phase', () => {
    expect(
      safetyCheck({ phases: [{ idx: 0, aiMinGreen: 10, aiMaxGreen: 30 }] }, limits, phaseLimits).ok
    ).toBe(true);
    expect(safetyCheck({ phases: [{ idx: 0, aiMaxGreen: 50 }] }, limits, phaseLimits).ok).toBe(
      false
    );
    expect(safetyCheck({ phases: [{ idx: 0, aiMinGreen: 6 }] }, limits, phaseLimits).ok).toBe(
      false
    );
  });

  it('refuses a phase whose limits are outside the AI bounds', () => {
    const result = safetyCheck({ phases: [{ idx: 1, aiMaxGreen: 50 }] }, limits, phaseLimits);
    expect(result.ok).toBe(false);
    expect(result.text).toContain('outside what the AI may use');
  });

  it('holds a reviewer proposal to the same box', () => {
    const bounds = boundsFromLimits(limits);
    expect(
      validateProposal({ phases: [{ idx: 0, aiMaxGreen: 30 }] }, def, { bounds, phaseLimits }).ok
    ).toBe(true);
    const tooLong = validateProposal({ phases: [{ idx: 0, aiMaxGreen: 50 }] }, def, {
      bounds,
      phaseLimits,
    });
    expect(tooLong.ok).toBe(false);

    const untunable = validateProposal({ phases: [{ idx: 1, aiMaxGreen: 50 }] }, def, {
      bounds,
      phaseLimits,
    });
    expect(untunable.ok).toBe(false);
    if (!untunable.ok) expect(untunable.reason).toContain('does not tune it');
  });
});

/* ------------------------------------------------------------- the reviewer */

describe('the reviewer', () => {
  it('shows the model the box of each phase, and none where there is none', () => {
    const bounds = boundsFromLimits({ ...DEFAULT_LIMITS, maxCeil: 30 });
    const S = stateIn('ai');
    S.G.minGreens[0] = 40;
    S.G.maxGreens[0] = 60;

    const state = buildInputState(S, bounds) as {
      phases: Array<{ effective: [number, number] | null }>;
    };
    expect(state.phases[0].effective).toBeNull();
    expect(state.phases[1].effective).toEqual([5, 30]);
  });

  it('refuses to tune a phase whose limits are outside the AI bounds', async () => {
    await AiModel.updateConfig({ limits: { ...DEFAULT_LIMITS, maxCeil: 30 } });
    answerWith({ phases: [{ idx: 0, aiMaxGreen: 30 }] });
    const S = stateIn('ai');
    S.G.minGreens[0] = 40;
    S.G.maxGreens[0] = 60;

    const outcome = await reviewJunction(S, new SimulatedController(junctionId, S));

    expect(outcome.accepted).toBe(false);
    expect(outcome.reason).toContain('does not tune it');
    expect(await InboxModel.listSuggestions([junctionId], 50)).toHaveLength(0);
  });

  it('does not ask to widen a limit that would not widen the AI’s box', async () => {
    // The AI's ceiling is at the limit people set, so a wider limit would
    // leave the AI's box exactly as wide as it is.
    await AiModel.updateConfig({ limits: { ...DEFAULT_LIMITS, maxCeil: 6 } });
    answerWith({});
    const S = starved(6);

    const outcome = await reviewJunction(S, new SimulatedController(junctionId, S));

    expect(outcome.widenRequestId).toBeNull();
    const asks = (await InboxModel.listSuggestions([junctionId], 50)).filter((row) =>
      row.key.startsWith('widen:')
    );
    expect(asks).toHaveLength(0);

    // With the ceiling above the limit, the same junction does ask.
    await AiModel.updateConfig({ limits: { ...DEFAULT_LIMITS } });
    answerWith({});
    const again = starved(6);
    const asked = await reviewJunction(again, new SimulatedController(junctionId, again));
    expect(asked.widenRequestId).toBeTruthy();
  });
});

/* ----------------------------------------------------------- the desk view */

describe('what the desk shows', () => {
  it('carries the AI bounds and each phase’s box', async () => {
    await AiModel.updateConfig({ limits: { ...DEFAULT_LIMITS, maxCeil: 30 } });
    const saved = await request(app)
      .put(`/api/junctions/${junctionId}/timing`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ phases: [{ idx: 0, minGreen: 40, maxGreen: 60 }] });
    expect(saved.status).toBe(200);

    const res = await request(app)
      .get(`/api/junctions/${junctionId}/timing`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.body.data.aiBounds).toEqual({ min: 5, max: 30 });
    expect(res.body.data.phases[0].effective).toBeNull();
    expect(res.body.data.phases[1].effective).toEqual({ min: 5, max: 30 });
  });
});

/* ------------------------------------------------------------ the chat card */

describe('the mode card', () => {
  const propose = async (mode: string) => {
    const ctx = await ctxFor();
    const result = await callTool('set_mode', ctx, JSON.stringify({ code: 'T14', mode }));
    const card = await request(app)
      .get(`/api/ai/actions/${result.action?.id}`)
      .set('Authorization', `Bearer ${maintainerToken}`);
    return (card.body.data?.preview?.checks ?? []) as Array<{
      level: string;
      text: { text?: string } | string;
    }>;
  };

  it('needs the manual permission for Manual, and says so', async () => {
    const checks = await propose('manual');
    const bad = checks
      .filter((check) => check.level === 'bad')
      .map((check) => (typeof check.text === 'string' ? check.text : (check.text?.text ?? '')));
    expect(bad.join(' ')).toContain('manual control permission');
  });

  it('still switches a maintainer with that permission to Manual', async () => {
    await pool.query('INSERT INTO maintainer_permission (user_id, perm) VALUES ($1, $2)', [
      maintainerId,
      'manual',
    ]);
    try {
      const checks = await propose('manual');
      expect(checks.filter((check) => check.level === 'bad')).toEqual([]);
    } finally {
      await pool.query('DELETE FROM maintainer_permission WHERE user_id = $1 AND perm = $2', [
        maintainerId,
        'manual',
      ]);
    }
  });

  it('lets a maintainer without it switch to fixed', async () => {
    const checks = await propose('fixed');
    expect(checks.filter((check) => check.level === 'bad')).toEqual([]);
  });
});
