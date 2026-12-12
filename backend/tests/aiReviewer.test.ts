import pool from '../src/config/db';
import { AiModel } from '../src/models/ai.model';
import { InboxModel } from '../src/models/inbox.model';
import { reviewJunction } from '../src/lib/ai/reviewer';
import { validateProposal } from '../src/lib/ai/safety';
import { SimulatedController } from '../src/engine/simulatedController';
import { createSimState } from '../src/engine/sim/state';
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

jest.setTimeout(120_000);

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
    answerWith({ maxGreen: 45, reasoning: 'The phase keeps reaching its maximum.' });
    const S = stateIn('fixed');
    const before = { ...S.G };

    const outcome = await reviewJunction(S, new SimulatedController(junctionId, S));

    expect(outcome.accepted).toBe(false);
    expect(outcome.reason).toBe('awaiting approval');
    expect(outcome.suggestionId).toBeDefined();
    expect(outcome.applied).toEqual({});

    const rows = await InboxModel.listSuggestions([junctionId], 50);
    const mine = rows.filter((row) => row.source === 'review');
    expect(mine).toHaveLength(1);
    expect(mine[0].id).toBe(outcome.suggestionId);
    expect(mine[0].action).toEqual({ maxGreen: 45 });
    expect(mine[0].status).toBe('pending');
    // The evidence, the sandbox comparison and the safety check all travel.
    expect(mine[0].why.length).toBeGreaterThanOrEqual(2);
    expect(mine[0].safety.ok).toBe(true);
    expect(mine[0].test).not.toBeNull();

    // The controller kept the parameters it had.
    expect({
      thru: S.G.thru,
      left: S.G.left,
      minGreen: S.G.minGreen,
      maxGreen: S.G.maxGreen,
    }).toEqual({
      thru: before.thru,
      left: before.left,
      minGreen: before.minGreen,
      maxGreen: before.maxGreen,
    });
  });

  it('records the decision as waiting, not as a change', async () => {
    answerWith({ minGreen: 8, reasoning: 'Short greens are discharging too early.' });
    const S = stateIn('fixed');
    await reviewJunction(S, new SimulatedController(junctionId, S));

    const decision = await pool.query<{ accepted: boolean; reject_reason: string | null }>(
      `SELECT accepted, reject_reason FROM ai_decision
        WHERE junction_id = $1 ORDER BY id DESC LIMIT 1`,
      [junctionId]
    );
    expect(decision.rows[0].accepted).toBe(false);
    expect(decision.rows[0].reject_reason).toBe('awaiting approval');
  });

  it('updates the open suggestion rather than adding a second one', async () => {
    answerWith({ maxGreen: 45 });
    await reviewJunction(stateIn('fixed'), new SimulatedController(junctionId, stateIn('fixed')));
    answerWith({ maxGreen: 50 });
    await reviewJunction(stateIn('fixed'), new SimulatedController(junctionId, stateIn('fixed')));

    const rows = await InboxModel.listSuggestions([junctionId], 50);
    const mine = rows.filter((row) => row.source === 'review');
    expect(mine).toHaveLength(1);
    expect(mine[0].action).toEqual({ maxGreen: 50 });
  });

  it('says why there is no simulator comparison when the sandbox cannot run it', async () => {
    answerWith({ maxGreen: 45, reasoning: 'The phase keeps reaching its maximum.' });
    const S = stateIn('ai');
    const outcome = await reviewJunction(S, new SimulatedController(junctionId, S));

    expect(outcome.suggestionId).toBeDefined();
    const row = await InboxModel.getSuggestion(outcome.suggestionId!);
    expect(row?.test).toBeNull();
    expect(row?.test_reason).toContain('AI mode');
  });
});

describe('what a junction under adaptive control may be asked to change', () => {
  it('refuses thru and left in AI mode, with a reason that says what to propose', () => {
    for (const mode of ['ai', 'actuated'] as const) {
      for (const proposal of [{ thru: 30 }, { left: 12 }, { thru: 30, left: 12 }]) {
        const result = validateProposal(proposal, def, undefined, mode);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.reason).toContain('no effect');
          expect(result.reason).toContain('minGreen');
        }
      }
    }
  });

  it('still takes the green bounds and a phase preference there', () => {
    const result = validateProposal(
      { minGreen: 8, maxGreen: 45, preferredPhase: 0 },
      def,
      undefined,
      'ai'
    );
    expect(result.ok).toBe(true);
  });

  it('takes thru and left on a fixed-time junction', () => {
    expect(validateProposal({ thru: 30, left: 12 }, def, undefined, 'fixed').ok).toBe(true);
  });

  it('records the refusal rather than proposing it', async () => {
    answerWith({ thru: 30, reasoning: 'A longer through green would help.' });
    const S = stateIn('ai');
    const before = { ...S.G };

    const outcome = await reviewJunction(S, new SimulatedController(junctionId, S));

    expect(outcome.accepted).toBe(false);
    expect(outcome.suggestionId).toBeUndefined();
    expect(outcome.reason).toContain('no effect');
    expect(S.G.thru).toBe(before.thru);

    const decision = await pool.query<{ accepted: boolean; reject_reason: string | null }>(
      `SELECT accepted, reject_reason FROM ai_decision
        WHERE junction_id = $1 ORDER BY id DESC LIMIT 1`,
      [junctionId]
    );
    expect(decision.rows[0].accepted).toBe(false);
    expect(decision.rows[0].reject_reason).toContain('no effect');
  });
});
