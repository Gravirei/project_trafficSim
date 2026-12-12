import request from 'supertest';
import jwt from 'jsonwebtoken';
import pool from '../src/config/db';
import app from '../src/app';
import { env } from '../src/config/env';
import { AiModel } from '../src/models/ai.model';
import { AiChatModel } from '../src/models/aiChat.model';
import { InboxModel } from '../src/models/inbox.model';
import { simServer } from '../src/engine/simServer';
import { DEFAULT_DEMAND, DEFAULT_DURATIONS } from '../src/engine/sim/constants';
import { SimulatedController } from '../src/engine/simulatedController';
import { toSimDef } from '../src/engine/sim/defs';
import { createSimState } from '../src/engine/sim/state';
import { step } from '../src/engine/sim/step';
import { runAnalysers } from '../src/lib/ai/analysers/runner';
import { reviewJunction } from '../src/lib/ai/reviewer';
import { chat } from '../src/lib/ai/provider';
import { callTool } from '../src/lib/ai/tools';
import type { ToolContext } from '../src/lib/ai/tools/types';
import {
  actionOf,
  DEFAULT_CAPABILITIES,
  mayApplyAutomatically,
  mayPropose,
  NEVER_AUTO,
  type Action,
  type ActionPolicy,
  type Capability,
} from '../src/lib/ai/agentConfig';
import type { AgentConfig } from '../src/models/ai.model';
import type { JunctionDef as DbJunctionDef } from '../src/models/junction.model';
import type { SimState } from '../src/engine/sim/types';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * What a switch in AI control actually stops.
 *
 * An action set to Off — or autonomy as a whole — has to close every path that
 * could propose or apply it: the analysers' suggestions, the reviewer's
 * proposals and its request to widen a limit, the assistant's cards and
 * proposals, and an approval in the inbox of something written before the
 * switch. Whatever it had already put in front of a person leaves "Needs you".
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

const ADMIN = 'ai-policy-admin';
const SUGGEST: ActionPolicy = {
  timing: 'suggest',
  prefer: 'suggest',
  wo: 'suggest',
  mode: 'suggest',
  wave: 'suggest',
  rule: 'suggest',
};

let adminToken = '';
let adminId = 0;
let conversationId = '';
let junctionId = '';
let junctionIds: string[] = [];
let def: ReturnType<typeof toSimDef>;
let configAtStart: AgentConfig | null = null;

async function setConfig(opts: {
  autonomy?: 'off' | 'suggest' | 'auto';
  actionPolicy?: ActionPolicy;
  capabilities?: Partial<Record<Capability, boolean>>;
}): Promise<void> {
  let capabilities: Record<Capability, boolean> | undefined;
  if (opts.capabilities) {
    const current = await AiModel.getPublicConfig();
    capabilities = {
      ...(current?.capabilities ?? DEFAULT_CAPABILITIES),
      ...opts.capabilities,
    } as Record<Capability, boolean>;
  }
  await AiModel.updateConfig({
    ...(opts.autonomy ? { autonomy: opts.autonomy } : {}),
    ...(opts.actionPolicy ? { actionPolicy: opts.actionPolicy } : {}),
    ...(capabilities ? { capabilities } : {}),
  });
}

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
function starved(): SimState {
  const S = stateIn('ai');
  S.G.maxGreens = S.G.maxGreens.map(() => 6);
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
    userId: adminId,
    role: 'ADMIN',
    junctionIds: null,
    config,
    conversationId,
    experimentRuns: 0,
  };
}

const call = (kind: string, ctx: ToolContext, params: unknown) =>
  callTool(kind, ctx, JSON.stringify(params));

const readCard = (id: string) =>
  request(app).get(`/api/ai/actions/${id}`).set('Authorization', `Bearer ${adminToken}`);
const approve = (id: string) =>
  request(app)
    .post(`/api/ai/actions/${id}/approve`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({});

const badChecks = (card: {
  body: {
    data?: { preview?: { checks: Array<{ level: string; text: { text?: string } | string }> } };
  };
}) =>
  (card.body.data?.preview?.checks ?? [])
    .filter((check) => check.level === 'bad')
    .map((check) => (typeof check.text === 'string' ? check.text : (check.text?.text ?? '')));

const suggestions = (kind?: string) =>
  InboxModel.listSuggestions(null, 100).then((rows) =>
    kind ? rows.filter((row) => row.kind === kind) : rows
  );

/** A rule that opens on every junction and clears itself within seconds. */
async function seedFlapping(rule: string): Promise<void> {
  const now = Date.now();
  for (let i = 0; i < 6; i += 1) {
    for (const id of junctionIds) {
      const opened = new Date(now - (i + 1) * 120_000);
      await pool.query(
        `INSERT INTO alerts (junction_id, rule, severity, title, detail, state, opened_at, resolved_at)
         VALUES ($1,$2,'critical','flapping test','detail','resolved',$3,$4)`,
        [id, rule, opened, new Date(opened.getTime() + 20_000)]
      );
    }
  }
}

/** One junction left in fixed mode, waiting four times its adaptive baseline. */
async function seedModeMismatch(): Promise<void> {
  const now = Date.now();
  for (let i = 0; i < 5; i += 1) {
    await pool.query(
      `INSERT INTO metrics_snapshots (junction_id, recorded_at, sim_t, phase, interval, queues,
                                      queue_max, queue_avg, wait_avg, wait_max, served, mode,
                                      served_delta, wait_interval)
       VALUES ($1, $2, 0, 0, 'G', '[1,2]'::jsonb, 5, 1, 40, 60, 100, 'fixed', 5, 40),
              ($1, $3, 0, 0, 'G', '[1,2]'::jsonb, 5, 1, 10, 20, 100, 'actuated', 5, 10)`,
      [junctionId, new Date(now - (i + 1) * 60_000), new Date(now - 6 * 3_600_000 - i * 60_000)]
    );
  }
}

beforeAll(async () => {
  await acquireDbLock();

  await pool.query('DELETE FROM users WHERE username = $1', [ADMIN]);
  const created = await pool.query<{ id: number }>(
    `INSERT INTO users (username, email, password_hash, role, must_change_password)
     VALUES ($1, $2, 'irrelevant', 'ADMIN', FALSE) RETURNING id`,
    [ADMIN, `${ADMIN}@example.com`]
  );
  adminId = created.rows[0].id;
  adminToken = jwt.sign({ id: adminId, username: ADMIN, role: 'ADMIN', tv: 0 }, env.JWT_SECRET, {
    expiresIn: '1h',
  });
  conversationId = await AiChatModel.create(adminId, 'policy tests');

  const rows = await pool.query<DbJunctionDef>('SELECT * FROM junction_def ORDER BY code');
  junctionIds = rows.rows.map((row) => row.id);
  const t14 = rows.rows.find((row) => row.code === 'T14') ?? rows.rows[0];
  junctionId = t14.id;
  def = toSimDef(t14);

  configAtStart = await AiModel.getPublicConfig();
  await setConfig({ autonomy: 'suggest', actionPolicy: SUGGEST });
  await simServer.initialize();
  // No AI range left over from another suite on the junction this one reviews.
  await simServer.resetGreenBounds(junctionId);
});

afterAll(async () => {
  if (configAtStart) {
    await setConfig({
      autonomy: configAtStart.autonomy,
      actionPolicy: configAtStart.actionPolicy,
      ...(configAtStart.capabilities ? { capabilities: configAtStart.capabilities } : {}),
    });
  }
  await pool.query('DELETE FROM ai_action WHERE user_id = $1', [adminId]);
  await pool.query('DELETE FROM suggestion');
  await pool.query('DELETE FROM ai_applied');
  await pool.query("DELETE FROM incident WHERE kind IN ('flapping', 'timing_changed')");
  await pool.query('DELETE FROM alerts');
  await pool.query('DELETE FROM metrics_snapshots WHERE junction_id = $1', [junctionId]);
  await simServer.resetGreenBounds(junctionId);
  await pool.query('DELETE FROM users WHERE username = $1', [ADMIN]);
  simServer.stop();
  releaseDbLock();
  await pool.end();
});

beforeEach(async () => {
  await pool.query('UPDATE alerts SET incident_id = NULL, muted = FALSE');
  await pool.query('DELETE FROM alerts');
  await pool.query('DELETE FROM suggestion');
  await pool.query('DELETE FROM incident');
  await pool.query('DELETE FROM ai_action WHERE user_id = $1', [adminId]);
  await pool.query('DELETE FROM ai_applied');
  await pool.query('DELETE FROM metrics_snapshots WHERE junction_id = $1', [junctionId]);
  await setConfig({ autonomy: 'suggest', actionPolicy: SUGGEST });
  chatMock.mockReset();
});

/* --------------------------------------------------------- the one table */

describe('which policy governs which kind', () => {
  it('maps every suggestion kind and every card kind to its action', () => {
    expect(actionOf('timing')).toBe('timing');
    expect(actionOf('prefer')).toBe('prefer');
    expect(actionOf('mode')).toBe('mode');
    expect(actionOf('wave')).toBe('wave');
    expect(actionOf('rule')).toBe('rule');
    expect(actionOf('wo')).toBe('wo');
    expect(actionOf('set_timing')).toBe('timing');
    expect(actionOf('respond_to_limit_request')).toBe('timing');
    expect(actionOf('undo_timing_change')).toBe('timing');
    expect(actionOf('set_mode')).toBe('mode');
    expect(actionOf('create_work_order')).toBe('wo');
    // A card no policy governs.
    expect(actionOf('acknowledge_alert')).toBeNull();
  });

  it('is off for autonomy off, and for an action switched off', () => {
    expect(mayPropose({ autonomy: 'off', actionPolicy: SUGGEST }, 'timing')).toBe(false);
    expect(
      mayPropose({ autonomy: 'suggest', actionPolicy: { ...SUGGEST, timing: 'off' } }, 'timing')
    ).toBe(false);
    expect(mayPropose({ autonomy: 'suggest', actionPolicy: SUGGEST }, 'timing')).toBe(true);
    expect(mayPropose({ autonomy: 'auto', actionPolicy: SUGGEST }, 'timing')).toBe(true);
  });

  it('never applies mode, wave or a rule change without a person', () => {
    for (const action of NEVER_AUTO) {
      expect(mayApplyAutomatically('auto', { ...SUGGEST, [action]: 'auto' }, action)).toBe(false);
    }
    expect(mayApplyAutomatically('auto', { ...SUGGEST, timing: 'auto' }, 'timing')).toBe(true);
    // Suggest never applies anything, whatever the policy.
    expect(mayApplyAutomatically('suggest', { ...SUGGEST, timing: 'auto' }, 'timing')).toBe(false);
  });
});

/* -------------------------------------------------------------- analysers */

describe('the analysers', () => {
  it('write no rule suggestion when Rule is off, and one when it suggests', async () => {
    await seedFlapping('detector_fault');
    await setConfig({ actionPolicy: { ...SUGGEST, rule: 'off' } });

    const off = await runAnalysers();
    // The incident is not an AI change, so it is written whatever the policy.
    expect(off.incidents).toBeGreaterThanOrEqual(1);
    expect(await suggestions('rule')).toHaveLength(0);

    await setConfig({ actionPolicy: SUGGEST });
    await runAnalysers();
    expect(await suggestions('rule')).toHaveLength(1);
  });

  it('write no mode suggestion when Mode is off, and one when it suggests', async () => {
    await seedModeMismatch();
    await setConfig({ actionPolicy: { ...SUGGEST, mode: 'off' } });

    await runAnalysers();
    expect(await suggestions('mode')).toHaveLength(0);

    await setConfig({ actionPolicy: SUGGEST });
    await runAnalysers();
    expect(await suggestions('mode')).toHaveLength(1);
  });

  it('write no green-wave suggestion when Wave is off, and one when it suggests', async () => {
    await setConfig({ capabilities: { wave: true }, actionPolicy: { ...SUGGEST, wave: 'off' } });

    await runAnalysers();
    expect(await suggestions('wave')).toHaveLength(0);

    await setConfig({ actionPolicy: SUGGEST });
    await runAnalysers();
    expect(await suggestions('wave')).toHaveLength(1);

    await setConfig({ capabilities: { wave: false } });
  });

  it('write nothing at all while autonomy is off', async () => {
    await seedFlapping('detector_fault');
    await seedModeMismatch();
    await setConfig({ autonomy: 'off', capabilities: { wave: true } });

    const result = await runAnalysers();
    expect(result.suggestions).toBe(0);
    expect(await suggestions()).toHaveLength(0);

    await setConfig({ capabilities: { wave: false } });
  });
});

/* ---------------------------------------------------------------- reviewer */

describe('the reviewer', () => {
  it('proposes no timing change when Timing is off, and says why', async () => {
    answerWith({ phases: [{ idx: 0, aiMaxGreen: 45 }], reasoning: 'The phase keeps maxing out.' });
    await setConfig({ actionPolicy: { ...SUGGEST, timing: 'off' } });
    const S = stateIn('ai');

    const outcome = await reviewJunction(S, new SimulatedController(junctionId, S));

    expect(outcome.accepted).toBe(false);
    expect(outcome.reason).toBe('not proposed: policy off');
    expect(outcome.suggestionId).toBeUndefined();
    expect(await suggestions()).toHaveLength(0);

    const decision = await pool.query<{ accepted: boolean; reject_reason: string | null }>(
      'SELECT accepted, reject_reason FROM ai_decision WHERE junction_id = $1 ORDER BY id DESC LIMIT 1',
      [junctionId]
    );
    expect(decision.rows[0].accepted).toBe(false);
    expect(decision.rows[0].reject_reason).toBe('not proposed: policy off');
  });

  it('proposes a timing change and applies nothing when Timing suggests', async () => {
    answerWith({ phases: [{ idx: 0, aiMaxGreen: 45 }] });
    const S = stateIn('ai');
    const before = [...S.G.aiMax];

    const outcome = await reviewJunction(S, new SimulatedController(junctionId, S));

    expect(outcome.reason).toBe('awaiting approval');
    const rows = await suggestions('timing');
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toEqual({ phases: [{ idx: 0, aiMaxGreen: 45 }] });
    expect(S.G.aiMax).toEqual(before);
  });

  it('applies a timing change itself only when Timing is Auto', async () => {
    answerWith({ phases: [{ idx: 0, aiMaxGreen: 45 }] });
    await setConfig({ autonomy: 'auto', actionPolicy: { ...SUGGEST, timing: 'auto' } });
    const S = stateIn('ai');
    // The review applies through the running junction, so that is where the
    // change is read back.
    const before = simServer.plan(junctionId)?.aiMax[0] ?? 60;

    const outcome = await reviewJunction(S, new SimulatedController(junctionId, S));

    expect(outcome.accepted).toBe(true);
    expect(outcome.applied.phases?.[0]?.idx).toBe(0);
    // The AI's own change is stepped, so it moves toward the target rather
    // than jumping there; nothing is left for a person to approve.
    const after = simServer.plan(junctionId)?.aiMax[0] ?? 0;
    expect(after).toBeLessThan(before);
    expect(after).toBeGreaterThanOrEqual(45);
    expect(await suggestions()).toHaveLength(0);
  });

  it('drops only the part whose action is off', async () => {
    answerWith({ phases: [{ idx: 0, aiMaxGreen: 45 }], preferredPhase: 1 });
    await setConfig({ actionPolicy: { ...SUGGEST, prefer: 'off' } });
    const S = stateIn('ai');

    await reviewJunction(S, new SimulatedController(junctionId, S));

    const rows = await suggestions('timing');
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toEqual({ phases: [{ idx: 0, aiMaxGreen: 45 }] });
    const decision = await pool.query<{ reject_reason: string | null }>(
      'SELECT reject_reason FROM ai_decision WHERE junction_id = $1 ORDER BY id DESC LIMIT 1',
      [junctionId]
    );
    expect(decision.rows[0].reject_reason).toContain('part not proposed: policy off');
  });

  it('proposes a phase preference as its own kind, and not at all when Prefer is off', async () => {
    answerWith({ preferredPhase: 1 });
    await setConfig({ actionPolicy: { ...SUGGEST, prefer: 'off' } });
    const S = stateIn('fixed');

    const off = await reviewJunction(S, new SimulatedController(junctionId, S));
    expect(off.reason).toBe('not proposed: policy off');
    expect(await suggestions('prefer')).toHaveLength(0);

    await setConfig({ actionPolicy: SUGGEST });
    await reviewJunction(stateIn('fixed'), new SimulatedController(junctionId, stateIn('fixed')));
    const rows = await suggestions('prefer');
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toEqual({ preferredPhase: 1 });
  });

  it('does not ask to widen a limit when Timing is off', async () => {
    answerWith({});
    await setConfig({ actionPolicy: { ...SUGGEST, timing: 'off' } });
    const S = starved();

    const outcome = await reviewJunction(S, new SimulatedController(junctionId, S));

    expect(outcome.widenRequestId).toBeNull();
    expect((await suggestions()).filter((row) => row.key.startsWith('widen:'))).toHaveLength(0);

    await setConfig({ actionPolicy: SUGGEST });
    const again = starved();
    const asked = await reviewJunction(again, new SimulatedController(junctionId, again));
    expect(asked.widenRequestId).toBeTruthy();
  });
});

/* ------------------------------------------------------------- chat cards */

describe('the assistant’s cards', () => {
  const CARDS: Array<{ kind: string; action: Action; params: Record<string, unknown> }> = [
    {
      kind: 'set_timing',
      action: 'timing',
      params: { code: 'T14', phases: [{ phase: 'P1', green: 20 }] },
    },
    { kind: 'set_mode', action: 'mode', params: { code: 'T14', mode: 'fixed' } },
    {
      kind: 'create_work_order',
      action: 'wo',
      params: { incidentId: 1, assigneeTeam: 'Field team A', text: 'Check the detector loop.' },
    },
  ];

  it.each(CARDS)(
    'refuses a $kind card when its action is off',
    async ({ kind, action, params }) => {
      await setConfig({ actionPolicy: { ...SUGGEST, [action]: 'off' } });
      const ctx = await ctxFor();

      const proposed = await call(kind, ctx, params);
      expect(proposed.ok).toBe(true);
      const card = await readCard(proposed.action!.id);
      expect(badChecks(card).join(' ')).toContain('switched off in AI control');
      expect((await approve(proposed.action!.id)).status).toBe(409);
    }
  );

  it.each(CARDS)('builds a $kind card when its action suggests', async ({ kind, params }) => {
    const ctx = await ctxFor();
    const proposed = await call(kind, ctx, params);
    const card = await readCard(proposed.action!.id);
    expect(badChecks(card).join(' ')).not.toContain('switched off in AI control');
  });

  it('refuses every governed card while autonomy is off', async () => {
    await setConfig({ autonomy: 'off' });
    const ctx = await ctxFor();

    for (const { kind, params } of CARDS) {
      const proposed = await call(kind, ctx, params);
      const card = await readCard(proposed.action!.id);
      expect(badChecks(card).join(' ')).toContain('switched off in AI control');
    }
  });

  it('proposes nothing through propose_change when that kind is off', async () => {
    await setConfig({ actionPolicy: { ...SUGGEST, timing: 'off' } });
    let ctx = await ctxFor();
    const refused = await call('propose_change', ctx, {
      code: 'T14',
      kind: 'timing',
      title: 'Prefer the north phase',
      why: ['The queue keeps growing'],
      action: { preferredPhase: 1 },
    });
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain('switched off in AI control');
    expect(await suggestions()).toHaveLength(0);

    await setConfig({ actionPolicy: { ...SUGGEST, rule: 'off' } });
    ctx = await ctxFor();
    const rule = await call('propose_change', ctx, {
      kind: 'rule',
      title: 'Debounce the detector fault',
      why: ['It flaps'],
      action: { rule: 'detector_fault', debounceS: 30 },
    });
    expect(rule.ok).toBe(false);

    await setConfig({ actionPolicy: SUGGEST });
    ctx = await ctxFor();
    const allowed = await call('propose_change', ctx, {
      code: 'T14',
      kind: 'timing',
      title: 'Prefer the north phase',
      why: ['The queue keeps growing'],
      action: { preferredPhase: 1 },
    });
    expect(allowed.ok).toBe(true);
    expect(await suggestions('timing')).toHaveLength(1);
  });

  it('drafts no work order when Work orders are off', async () => {
    await setConfig({ actionPolicy: { ...SUGGEST, wo: 'off' } });
    const ctx = await ctxFor();

    const refused = await call('draft_work_order', ctx, {
      code: 'T14',
      assigneeTeam: 'Field team A',
      title: 'Check the detector loop',
      text: 'The north approach loop has not reported for two days.',
    });
    expect(refused.ok).toBe(false);
    expect(await suggestions('wo')).toHaveLength(0);
  });
});

/* ------------------------------------------------------- inbox and switch */

describe('an approval after the switch', () => {
  it('refuses to apply a suggestion whose action was switched off meanwhile', async () => {
    const suggestion = await InboxModel.upsertSuggestion({
      key: 'policy:test:timing',
      kind: 'timing',
      junctionIds: [junctionId],
      title: 'Raise P1',
      why: ['The phase keeps maxing out'],
      action: { phases: [{ idx: 0, maxGreen: 45 }] },
      safety: { ok: true, text: 'inside the limits' },
      confidence: 0.7,
      risk: 'medium',
      source: 'analyser',
    });
    // Switched off behind the route's back, so the row is still waiting.
    await pool.query(
      "UPDATE ai_config SET action_policy = jsonb_set(action_policy, '{timing}', '\"off\"')"
    );

    const decided = await request(app)
      .post(`/api/inbox/suggestions/${suggestion.id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(decided.status).toBe(409);
    expect(decided.body.error).toContain('switched off in AI control');
  });
});

describe('switching an action off in AI control', () => {
  const pending = (kind: string, key: string) =>
    InboxModel.upsertSuggestion({
      key,
      kind,
      junctionIds: [junctionId],
      title: `A ${kind} suggestion`,
      why: ['Something is wrong'],
      action: { phases: [{ idx: 0, maxGreen: 45 }] },
      safety: { ok: true, text: 'inside the limits' },
      confidence: 0.7,
      risk: 'medium',
      source: 'analyser',
    });

  it('expires what was waiting for that action, and leaves the rest', async () => {
    await pending('timing', 'policy:switch:timing');
    await pending('mode', 'policy:switch:mode');

    const res = await request(app)
      .put('/api/ai/config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ actionPolicy: { ...SUGGEST, timing: 'off' } });
    expect(res.status).toBe(200);

    const timing = (await suggestions('timing'))[0];
    const mode = (await suggestions('mode'))[0];
    expect(timing.status).toBe('expired');
    expect(timing.reason).toBe('switched off in AI control');
    expect(mode.status).toBe('pending');

    const audit = await pool.query<{ after: { kinds: string[]; count: number } }>(
      "SELECT after FROM audit_log WHERE action = 'ai.suggestions.expired' ORDER BY id DESC LIMIT 1"
    );
    expect(audit.rows[0].after.kinds).toEqual(['timing']);
    expect(audit.rows[0].after.count).toBe(1);
  });

  it('expires everything governed when autonomy goes off', async () => {
    await pending('timing', 'policy:autonomy:timing');
    await pending('mode', 'policy:autonomy:mode');

    const res = await request(app)
      .put('/api/ai/config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ autonomy: 'off' });
    expect(res.status).toBe(200);

    const rows = await suggestions();
    expect(rows.every((row) => row.status === 'expired')).toBe(true);
  });

  it('leaves them alone when nothing was switched off', async () => {
    await pending('timing', 'policy:steady:timing');

    const res = await request(app)
      .put('/api/ai/config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ actionPolicy: { ...SUGGEST, timing: 'auto' } });
    expect(res.status).toBe(200);
    expect((await suggestions('timing'))[0].status).toBe('pending');
  });
});
