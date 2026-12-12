import pool from '../src/config/db';
import { AiModel } from '../src/models/ai.model';
import { InboxModel } from '../src/models/inbox.model';
import { reviewJunction } from '../src/lib/ai/reviewer';
import { validateProposal } from '../src/lib/ai/safety';
import { SimulatedController } from '../src/engine/simulatedController';
import { createSimState } from '../src/engine/sim/state';
import { step } from '../src/engine/sim/step';
import { InboxModel as Inbox } from '../src/models/inbox.model';
import { toSimDef } from '../src/engine/sim/defs';
import { DEFAULT_DEMAND, DEFAULT_DURATIONS } from '../src/engine/sim/constants';
import { chat } from '../src/lib/ai/provider';
import { DEFAULT_CAPABILITIES } from '../src/lib/ai/agentConfig';
import type { JunctionDef as DbJunctionDef } from '../src/models/junction.model';
import type { SimState } from '../src/engine/sim/types';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * What an AI review does when it is not allowed to apply.
 *
 * Suggest only used to mean the proposal was written to the decision log and
 * went nowhere. It now reaches the Agent inbox, where a person can approve it,
 * and the decision log says it is waiting rather than claiming a change.
 */

jest.setTimeout(900_000);

// The sandbox comparison is the slow part of a review; a short one keeps this
// suite inside the time the others can wait for the test database lock.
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

let junctionId = '';
let LIMITS: Array<{ minGreen: number; maxGreen: number }> = [];
let def: ReturnType<typeof toSimDef>;
let originalAutonomy = 'off';
let originalPolicy: unknown = null;
let originalCapabilities: unknown = null;

/** A live state for the seeded junction, in the mode the test needs. */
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

beforeAll(async () => {
  await acquireDbLock();
  const row = await pool.query<DbJunctionDef>('SELECT * FROM junction_def ORDER BY id LIMIT 1');
  junctionId = row.rows[0].id;
  def = toSimDef(row.rows[0]);
  LIMITS = def.phases.map(() => ({ minGreen: 5, maxGreen: 60 }));

  const config = await AiModel.getConfig();
  originalAutonomy = config?.autonomy ?? 'off';
  originalPolicy = config?.actionPolicy ?? null;
  originalCapabilities = config?.capabilities ?? null;
  // Suggest only, and able to talk to a model.
  await AiModel.updateConfig({
    autonomy: 'suggest',
    capabilities: { ...(config?.capabilities ?? DEFAULT_CAPABILITIES), review: true },
  });
});

afterAll(async () => {
  await pool.query("DELETE FROM suggestion WHERE source = 'review'");
  await pool.query(
    "DELETE FROM ai_decision WHERE junction_id = $1 AND reject_reason = 'awaiting approval'",
    [junctionId]
  );
  await AiModel.updateConfig({
    autonomy: originalAutonomy as 'off',
    ...(originalPolicy ? { actionPolicy: originalPolicy as never } : {}),
    ...(originalCapabilities ? { capabilities: originalCapabilities as never } : {}),
  });
  releaseDbLock();
  await pool.end();
});

beforeEach(async () => {
  await pool.query("DELETE FROM suggestion WHERE source = 'review'");
  chatMock.mockReset();
});

describe('a review the AI may not apply', () => {
  it('puts exactly one suggestion in the inbox and changes nothing', async () => {
    answerWith({
      phases: [{ idx: 0, aiMaxGreen: 45 }],
      reasoning: 'The phase keeps reaching its maximum.',
    });
    const S = stateIn('ai');
    const before = {
      greens: [...S.G.greens],
      minGreens: [...S.G.minGreens],
      maxGreens: [...S.G.maxGreens],
      aiMin: [...S.G.aiMin],
      aiMax: [...S.G.aiMax],
    };

    const outcome = await reviewJunction(S, new SimulatedController(junctionId, S));

    expect(outcome.accepted).toBe(false);
    expect(outcome.reason).toBe('awaiting approval');
    expect(outcome.suggestionId).toBeDefined();
    expect(outcome.applied).toEqual({});

    const rows = await InboxModel.listSuggestions([junctionId], 50);
    const mine = rows.filter((row) => row.source === 'review');
    expect(mine).toHaveLength(1);
    expect(mine[0].id).toBe(outcome.suggestionId);
    expect(mine[0].action).toEqual({ phases: [{ idx: 0, aiMaxGreen: 45 }] });
    expect(mine[0].status).toBe('pending');
    // The evidence, the sandbox comparison and the safety check all travel.
    expect(mine[0].why.length).toBeGreaterThanOrEqual(2);
    expect(mine[0].safety.ok).toBe(true);
    expect(mine[0].test).not.toBeNull();

    // The controller kept the parameters it had.
    expect({
      greens: S.G.greens,
      minGreens: S.G.minGreens,
      maxGreens: S.G.maxGreens,
      aiMin: S.G.aiMin,
      aiMax: S.G.aiMax,
    }).toEqual(before);

    // And the decision log says it is waiting, not that something changed.
    const decision = await pool.query<{ accepted: boolean; reject_reason: string | null }>(
      `SELECT accepted, reject_reason FROM ai_decision
        WHERE junction_id = $1 ORDER BY id DESC LIMIT 1`,
      [junctionId]
    );
    expect(decision.rows[0].accepted).toBe(false);
    expect(decision.rows[0].reject_reason).toBe('awaiting approval');
  });

  it('updates the open suggestion rather than adding a second one', async () => {
    // A phase preference is compared by no sandbox, so this costs no simulation.
    answerWith({ preferredPhase: 0 });
    await reviewJunction(stateIn('fixed'), new SimulatedController(junctionId, stateIn('fixed')));
    answerWith({ preferredPhase: 1 });
    await reviewJunction(stateIn('fixed'), new SimulatedController(junctionId, stateIn('fixed')));

    const rows = await InboxModel.listSuggestions([junctionId], 50);
    const mine = rows.filter((row) => row.source === 'review');
    expect(mine).toHaveLength(1);
    expect(mine[0].action).toEqual({ preferredPhase: 1 });
  });

  it('compares an AI junction in the sandbox as the adaptive control it would run', async () => {
    answerWith({
      phases: [{ idx: 0, aiMaxGreen: 45 }],
      reasoning: 'The phase keeps reaching its maximum.',
    });
    const S = stateIn('ai');
    const outcome = await reviewJunction(S, new SimulatedController(junctionId, S));

    expect(outcome.suggestionId).toBeDefined();
    const row = await InboxModel.getSuggestion(outcome.suggestionId!);
    expect(row?.test).not.toBeNull();
    expect(row?.test_reason).toBeNull();
  });

  it('says why there is no comparison when the junction is held in manual', async () => {
    answerWith({ phases: [{ idx: 0, aiMaxGreen: 45 }] });
    const S = stateIn('manual');
    const outcome = await reviewJunction(S, new SimulatedController(junctionId, S));

    const row = await InboxModel.getSuggestion(outcome.suggestionId!);
    expect(row?.test).toBeNull();
    expect(row?.test_reason).toContain('manual');
  });
});

describe('what the AI may never change', () => {
  it('refuses the limits and the fixed greens, and says they are set by people', () => {
    for (const proposal of [{ thru: 30 }, { left: 12 }, { minGreen: 8 }, { maxGreen: 45 }]) {
      const result = validateProposal(proposal, def, { phaseLimits: LIMITS });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('set by people');
    }
  });

  it('refuses an AI range that would leave a phase’s limits', () => {
    const result = validateProposal({ phases: [{ idx: 0, aiMaxGreen: 61 }] }, def, {
      phaseLimits: LIMITS,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('limits');
  });

  it('takes an AI range inside the limits, and a phase preference', () => {
    const result = validateProposal(
      { phases: [{ idx: 0, aiMinGreen: 8, aiMaxGreen: 45 }], preferredPhase: 0 },
      def,
      { phaseLimits: LIMITS }
    );
    expect(result.ok).toBe(true);
  });

  it('records the refusal rather than proposing it', async () => {
    answerWith({ maxGreen: 45, reasoning: 'A longer green would help.' });
    const S = stateIn('ai');
    const before = [...S.G.maxGreens];

    const outcome = await reviewJunction(S, new SimulatedController(junctionId, S));

    expect(outcome.accepted).toBe(false);
    expect(outcome.suggestionId).toBeUndefined();
    expect(outcome.reason).toContain('set by people');
    expect(S.G.maxGreens).toEqual(before);

    const decision = await pool.query<{ accepted: boolean; reject_reason: string | null }>(
      `SELECT accepted, reject_reason FROM ai_decision
        WHERE junction_id = $1 ORDER BY id DESC LIMIT 1`,
      [junctionId]
    );
    expect(decision.rows[0].accepted).toBe(false);
    expect(decision.rows[0].reject_reason).toContain('set by people');
  });
});

describe('asking a person to widen a limit', () => {
  /** A junction whose phases keep hitting a limit that is too tight. */
  function starved(): ReturnType<typeof stateIn> {
    const S = stateIn('ai');
    S.G.maxGreens = S.G.maxGreens.map(() => 6);
    // Five simulated minutes is enough for several greens per phase.
    for (let t = 0; t < 180; t += 1 / 30) step(S, 1 / 30);
    return S;
  }

  it('raises a request when a phase keeps maxing out with a queue behind it', async () => {
    answerWith({});
    const S = starved();
    const before = [...S.G.maxGreens];

    await reviewJunction(S, new SimulatedController(junctionId, S));

    const rows = await Inbox.listSuggestions([junctionId], 50);
    const ask = rows.find((row) => row.key.startsWith('widen:'));
    expect(ask).toBeDefined();
    expect(ask!.status).toBe('pending');
    expect(ask!.title).toContain('Widen P');
    expect(ask!.why.length).toBeGreaterThanOrEqual(3);
    expect(ask!.test).not.toBeNull();
    // It is a request: the limit itself has not moved.
    expect(S.G.maxGreens).toEqual(before);
  });

  it('does not ask again for a phase a person declined', async () => {
    answerWith({});
    const S = starved();
    await reviewJunction(S, new SimulatedController(junctionId, S));

    const rows = await Inbox.listSuggestions([junctionId], 50);
    const ask = rows.find((row) => row.key.startsWith('widen:'));
    expect(ask).toBeDefined();
    const key = ask!.key;
    await Inbox.decideSuggestion(ask!.id, 'rejected', null, 'Not now');

    const again = starved();
    await reviewJunction(again, new SimulatedController(junctionId, again));

    // The phase that was declined is left alone; another phase may still ask.
    const open = (await Inbox.listSuggestions([junctionId], 50)).filter(
      (row) => row.key === key && row.status === 'pending'
    );
    expect(open).toHaveLength(0);
  });
});
