import { AiModel } from '../../models/ai.model';
import { InboxModel, type SuggestionRow } from '../../models/inbox.model';
import { ExperimentRunner, seedFrom, type VariantParams } from '../../engine/experimentRunner';
import { chat, ProviderError } from './provider';
import {
  boundsFromLimits,
  cooldownRemaining,
  planSteps,
  safetyCheck,
  validateProposal,
  type AiProposal,
} from './safety';
import { mayApplyAutomatically, modelUsable, type Action, type Limits } from './agentConfig';
import { logger } from '../../config/logger';
import { text } from '../i18n/text';
import { KEYS } from '../i18n/keys/inbox';
import { detectLanguage } from '../i18n/language';
import { modeIsAdaptive } from '../../engine/sim/controller';
import type { ControllerAdapter } from '../../engine/controllerAdapter';
import type { Mode, SimState } from '../../engine/sim/types';

export interface ReviewOutcome {
  junctionId: string;
  accepted: boolean;
  reason?: string;
  proposal?: AiProposal;
  /** What was actually changed. Empty unless the AI was allowed to apply. */
  applied: AiProposal;
  costUsd: number;
  decisionId?: string;
  /** The inbox row a person may approve, when the AI was not allowed to apply. */
  suggestionId?: string;
}

const SYSTEM_PROMPT = `You tune the parameters of a traffic signal controller.
You do NOT choose individual phases and you cannot add movements.

Reply with a JSON object and nothing else. Every field is optional:
  thru           seconds of green for a through phase
  left           seconds of green for a left-turn phase
  minGreen       shortest green the controller may give
  maxGreen       longest green the controller may give
  preferredPhase index of the phase to favour next
  reasoning      one or two sentences an operator can read and challenge

Only suggest a change the data justifies. If nothing needs changing, reply
with an empty object.`;

/** What the mode means for the fields, so the model is not asked to guess. */
function modeNote(mode: Mode): string {
  return modeIsAdaptive(mode)
    ? '\nThis junction is under adaptive control, where the green comes from the measured flow: thru and left have no effect there, so do not propose them. Only minGreen, maxGreen and preferredPhase change anything.'
    : '';
}

/** The state the model is shown. Also stored, so a decision can be replayed. */
export function buildInputState(S: SimState): Record<string, unknown> {
  const queues = S.J.legs.map(
    (_, leg) => S.vehs.filter((v) => v.path.legA === leg && v.s < v.path.stopS).length
  );
  return {
    junction: { id: S.J.id, code: S.J.code, name: S.J.name, legs: S.J.legs.length },
    mode: S.ctl.mode,
    phase: S.ctl.phase,
    interval: S.ctl.interval,
    queuesByApproach: queues,
    totalQueue: queues.reduce((a, b) => a + b, 0),
    served: S.stats.served,
    avgWait: S.stats.served > 0 ? Math.round((S.stats.waitSum / S.stats.served) * 10) / 10 : 0,
    maxWait: Math.round(S.stats.waitMax * 10) / 10,
    timing: { thru: S.G.thru, left: S.G.left, yellow: S.G.yellow, allred: S.G.allred },
    phases: S.J.phases.map((p, i) => ({ index: i, name: p.name, kind: p.dur })),
  };
}

function parseJson(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    // Some providers wrap JSON in a fenced block despite the response format.
    const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fenced) {
      try {
        return JSON.parse(fenced[1]);
      } catch {
        return null;
      }
    }
    return null;
  }
}

type TimingParam = 'thru' | 'left' | 'minGreen' | 'maxGreen';
const TIMING_PARAMS: readonly TimingParam[] = ['thru', 'left', 'minGreen', 'maxGreen'];

function currentValue(S: SimState, param: TimingParam): number {
  switch (param) {
    case 'thru':
      return S.G.thru;
    case 'left':
      return S.G.left;
    case 'minGreen':
      return S.G.minGreen;
    case 'maxGreen':
      return S.G.maxGreen;
  }
}

/**
 * Applies one step of every timing change in a proposal, and records what it
 * did so the next sweep can take the next step.
 *
 * A change larger than `stepPct` is split into equal steps; only the first is
 * applied now, and the junction is then locked for `cooldownMin`. That is why
 * the approved demo shows 45 → 50 → 55 rather than 45 → 55.
 */
async function applyTiming(
  S: SimState,
  adapter: ControllerAdapter,
  proposal: AiProposal,
  limits: Limits,
  decisionId: string | null
): Promise<{ applied: AiProposal; refusal?: string }> {
  const applied: AiProposal = {};
  const patch: Record<string, number> = {};
  const before: Partial<Record<TimingParam, number>> = {};

  for (const param of TIMING_PARAMS) {
    const target = proposal[param];
    if (target === undefined) continue;
    const current = currentValue(S, param);
    const steps = planSteps(current, target, limits.stepPct);
    if (steps.length === 0) continue;
    patch[param] = steps[0];
    before[param] = current;
  }

  if (Object.keys(patch).length === 0) return { applied };

  // Timing changes go through the controller contract like every other caller,
  // so a real controller would receive them as protocol messages.
  const contract: Record<string, number> = {};
  if (patch.thru !== undefined) contract.thru = patch.thru;
  if (patch.left !== undefined) contract.left = patch.left;
  if (Object.keys(contract).length > 0) {
    const result = adapter.setTimings(contract);
    if (!result.ok) return { applied, refusal: result.reason };
  }

  for (const param of TIMING_PARAMS) {
    const next = patch[param];
    if (next === undefined) continue;
    // The green bounds are a controller-wide safety property, not a protocol
    // message, so they are applied to the controller itself.
    if (param === 'minGreen') S.G.minGreen = next;
    if (param === 'maxGreen') S.G.maxGreen = next;
    applied[param] = next;
    await AiModel.recordApplied({
      junctionId: S.J.id,
      param,
      before: before[param],
      after: next,
      target: proposal[param],
      decisionId,
    });
  }

  return { applied };
}

/** How long a sandbox comparison runs for, in simulated seconds. */
const REVIEW_TEST_SECONDS = 900;

/**
 * The simulator comparison that goes on the suggestion.
 *
 * The sandbox reproduces a junction in fixed or actuated control, so a change
 * to the plan or the green bounds can be measured. It cannot reproduce AI mode
 * or a phase preference, and says so rather than attaching a number that means
 * nothing.
 */
async function sandboxTest(
  S: SimState,
  proposal: AiProposal
): Promise<{ test: unknown; testReason: string | null }> {
  const noTest = (reason: string) => ({ test: null, testReason: reason });

  if (S.ctl.mode === 'ai') {
    return noTest('this junction is in AI mode, which the sandbox cannot run');
  }
  if (S.ctl.mode === 'manual') {
    return noTest('a junction held in manual cannot be compared in the simulator');
  }
  const comparable = ['thru', 'left', 'minGreen', 'maxGreen'] as const;
  if (!comparable.some((param) => proposal[param] !== undefined)) {
    return noTest('a phase preference cannot be compared in the single-junction simulator');
  }

  const current: VariantParams = {
    thru: S.G.thru,
    left: S.G.left,
    minGreen: S.G.minGreen,
    maxGreen: S.G.maxGreen,
  };
  const proposed: VariantParams = { ...current };
  for (const param of comparable) {
    const value = proposal[param];
    if (value !== undefined) proposed[param] = value;
  }

  try {
    const variant = await ExperimentRunner.runVariant({
      junctionId: S.J.id,
      name: `Review check: ${S.J.code}`,
      seed: seedFrom(`${S.J.id}:review`),
      durationS: REVIEW_TEST_SECONDS,
      demand: S.G.demand,
      current: { mode: S.ctl.mode, params: current },
      proposed: { mode: S.ctl.mode, params: proposed },
      createdBy: 1,
    });
    return {
      test: {
        experimentId: variant.experimentId,
        now: {
          avgWait: variant.current.avgWait,
          p95Queue: variant.current.p95Queue,
          served: variant.current.served,
        },
        proposed: {
          avgWait: variant.proposed.avgWait,
          p95Queue: variant.proposed.p95Queue,
          served: variant.proposed.served,
        },
        changePct:
          variant.current.avgWait > 0
            ? ((variant.proposed.avgWait - variant.current.avgWait) / variant.current.avgWait) * 100
            : 0,
      },
      testReason: null,
    };
  } catch (err) {
    logger.warn({ err, junction: S.J.id }, 'review variant run failed');
    return noTest(
      err instanceof Error ? err.message : 'the simulator could not run this comparison'
    );
  }
}

/**
 * Puts a proposal the AI may not apply into the Agent inbox, so it reaches a
 * person instead of ending in the decision log.
 *
 * The key is the junction and the parameters, not the values: a second review
 * that proposes something else for the same parameter updates the open row
 * rather than adding a second one to decide between.
 */
async function raiseSuggestion(
  S: SimState,
  proposal: AiProposal,
  limits: Limits
): Promise<SuggestionRow> {
  const action: Record<string, number> = {};
  for (const param of ['thru', 'left', 'minGreen', 'maxGreen', 'preferredPhase'] as const) {
    const value = proposal[param];
    if (value !== undefined) action[param] = value;
  }

  const change = Object.entries(action)
    .map(([param, value]) => `${param} ${value}${param === 'preferredPhase' ? '' : ' s'}`)
    .join(', ');
  const title = `${S.J.code} · change ${change}`;

  const avgWait = S.stats.served > 0 ? Math.round((S.stats.waitSum / S.stats.served) * 10) / 10 : 0;
  const maxWait = Math.round(S.stats.waitMax * 10) / 10;
  const queue = S.vehs.filter((v) => v.s < v.path.stopS).length;
  const why = [
    `Average wait ${avgWait} s, longest ${maxWait} s`,
    `${queue} vehicles queued across ${S.J.legs.length} approaches`,
  ];
  const whyI18n = [
    text(KEYS.review.whyWait, why[0], { avgWait, maxWait }),
    text(KEYS.review.whyQueue, why[1], { queue, approaches: S.J.legs.length }),
  ];
  // The model's own sentence cannot be keyed; the row says which language it
  // is in, and the console says so when that is not the reader's.
  const reasoning = proposal.reasoning?.trim();
  if (reasoning) why.push(reasoning);

  const { test, testReason } = await sandboxTest(S, proposal);

  return InboxModel.upsertSuggestion({
    key: `review:${S.J.id}:${Object.keys(action).sort().join('+')}`,
    kind: 'timing',
    junctionIds: [S.J.id],
    title,
    titleI18n: text(KEYS.review.title, title, { code: S.J.code, change }),
    why,
    whyI18n,
    action,
    test,
    testReason,
    safety: safetyCheck(action, limits),
    confidence: 0.6,
    risk: 'medium',
    source: 'review',
    analysisLanguage: reasoning ? detectLanguage(reasoning) : null,
    expiresAt: new Date(Date.now() + 6 * 3_600_000),
  });
}

/**
 * One review of one junction.
 *
 * Every path either applies a validated proposal the configuration allows, or
 * leaves the controller exactly as it was. Nothing the model says reaches the
 * simulation without passing `validateProposal` and the autonomy policy.
 */
export async function reviewJunction(
  S: SimState,
  adapter: ControllerAdapter
): Promise<ReviewOutcome> {
  const junctionId = S.J.id;
  const inputState = buildInputState(S);
  const empty = { junctionId, accepted: false, applied: {}, costUsd: 0 };

  const config = await AiModel.getConfig();
  if (!config) return { ...empty, reason: 'AI layer not configured' };
  if (config.autonomy === 'off') return { ...empty, reason: 'AI autonomy is off' };
  if (!config.capabilities.review) return { ...empty, reason: 'AI review is disabled' };
  if (!modelUsable(config)) return { ...empty, reason: 'no model key' };
  if (config.junctionScope.length > 0 && !config.junctionScope.includes(junctionId)) {
    return { ...empty, reason: 'junction is outside the AI scope' };
  }

  const spend = await AiModel.spendToday();
  if (Number(spend.spent_usd) >= config.dailyCapUsd) {
    await AiModel.recordDecision({
      junctionId,
      inputState,
      proposed: null,
      applied: null,
      accepted: false,
      rejectReason: 'daily spend cap reached',
      costUsd: 0,
    });
    return { ...empty, reason: 'daily spend cap reached' };
  }

  let content: string;
  let promptTokens = 0;
  let outputTokens = 0;
  let latencyMs = 0;
  let costUsd = 0;
  let costEstimated = false;
  let costSource: 'provider' | 'list_price' | 'catalogue' | 'estimate' | undefined;

  try {
    const response = await chat({
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      model: config.model,
      modelMeta: config.modelMeta[config.model],
      system: SYSTEM_PROMPT + modeNote(S.ctl.mode),
      user: JSON.stringify(inputState),
    });
    content = response.content;
    promptTokens = response.promptTokens;
    outputTokens = response.outputTokens;
    latencyMs = response.latencyMs;
    costUsd = response.costUsd;
    costEstimated = response.costEstimated;
    costSource = response.costSource;
  } catch (err) {
    const reason = err instanceof ProviderError ? `${err.kind}: ${err.message}` : 'provider error';
    await AiModel.recordDecision({
      junctionId,
      inputState,
      proposed: null,
      applied: null,
      accepted: false,
      rejectReason: reason,
      costUsd: 0,
    });
    logger.warn({ junctionId, reason }, 'AI review failed; controller keeps its parameters');
    return { ...empty, reason };
  }

  const parsed = parseJson(content);

  if (parsed === null) {
    await AiModel.recordDecision({
      junctionId,
      inputState,
      proposed: content.slice(0, 2000),
      applied: null,
      accepted: false,
      rejectReason: 'malformed: response was not JSON',
      reasoning: null,
      promptTokens,
      outputTokens,
      costUsd,
      costEstimated,
      costSource,
      latencyMs,
    });
    return { ...empty, reason: 'malformed response', costUsd };
  }

  const validation = validateProposal(parsed, S.J, boundsFromLimits(config.limits), S.ctl.mode);
  if (!validation.ok) {
    await AiModel.recordDecision({
      junctionId,
      inputState,
      proposed: parsed,
      applied: null,
      accepted: false,
      rejectReason: `rejected: ${validation.reason}`,
      reasoning:
        typeof (parsed as { reasoning?: unknown }).reasoning === 'string'
          ? String((parsed as { reasoning: string }).reasoning).slice(0, 2000)
          : null,
      promptTokens,
      outputTokens,
      costUsd,
      costEstimated,
      costSource,
      latencyMs,
    });
    return { ...empty, reason: validation.reason, costUsd };
  }

  const proposal = validation.value;

  // Which parts of this proposal the AI may apply on its own.
  const mayApply: Record<Action, boolean> = {
    timing: mayApplyAutomatically(config.autonomy, config.actionPolicy, 'timing'),
    prefer: mayApplyAutomatically(config.autonomy, config.actionPolicy, 'prefer'),
    wo: false,
    mode: false,
    wave: false,
    rule: false,
  };

  const wantsTiming = TIMING_PARAMS.some((param) => proposal[param] !== undefined);
  const wantsPrefer = proposal.preferredPhase !== undefined;
  const nothingToApply = !wantsTiming && !wantsPrefer;

  if (nothingToApply) {
    const decisionId = await AiModel.recordDecision({
      junctionId,
      inputState,
      proposed: proposal,
      applied: {},
      accepted: true,
      reasoning: proposal.reasoning ?? null,
      promptTokens,
      outputTokens,
      costUsd,
      costEstimated,
      costSource,
      latencyMs,
    });
    return { junctionId, accepted: true, proposal, applied: {}, costUsd, decisionId };
  }

  if (!(wantsTiming && mayApply.timing) && !(wantsPrefer && mayApply.prefer)) {
    // Suggest only, or the policy for this action is not Auto: the proposal
    // waits in the Agent inbox for a person, and the decision log says so
    // rather than claiming a change that never happened.
    const suggestion = await raiseSuggestion(S, proposal, config.limits);
    const decisionId = await AiModel.recordDecision({
      junctionId,
      inputState,
      proposed: proposal,
      applied: {},
      accepted: false,
      rejectReason: 'awaiting approval',
      reasoning: proposal.reasoning ?? null,
      promptTokens,
      outputTokens,
      costUsd,
      costEstimated,
      costSource,
      latencyMs,
    });
    return {
      junctionId,
      accepted: false,
      proposal,
      applied: {},
      costUsd,
      decisionId,
      suggestionId: suggestion.id,
      reason: 'awaiting approval',
    };
  }

  const wait = cooldownRemaining(
    await AiModel.lastAppliedAt(junctionId),
    config.limits.cooldownMin
  );
  if (wait > 0) {
    await AiModel.recordDecision({
      junctionId,
      inputState,
      proposed: proposal,
      applied: {},
      accepted: false,
      rejectReason: `cooldown: ${Math.ceil(wait)} min left`,
      reasoning: proposal.reasoning ?? null,
      promptTokens,
      outputTokens,
      costUsd,
      costEstimated,
      costSource,
      latencyMs,
    });
    return { ...empty, proposal, reason: 'cooldown', costUsd };
  }

  const decisionId = await AiModel.recordDecision({
    junctionId,
    inputState,
    proposed: proposal,
    applied: {},
    accepted: true,
    reasoning: proposal.reasoning ?? null,
    promptTokens,
    outputTokens,
    costUsd,
    latencyMs,
  });

  let applied: AiProposal = {};

  if (wantsTiming && mayApply.timing) {
    const result = await applyTiming(S, adapter, proposal, config.limits, decisionId);
    if (result.refusal) {
      await AiModel.recordDecision({
        junctionId,
        inputState,
        proposed: proposal,
        applied: {},
        accepted: false,
        rejectReason: result.refusal,
        costUsd: 0,
      });
      return { ...empty, proposal, reason: result.refusal };
    }
    applied = { ...applied, ...result.applied };
  }

  if (wantsPrefer && mayApply.prefer && proposal.preferredPhase !== undefined) {
    // A bounded weight on that phase's green (see CONTROL.preferWeight). The
    // ring order is untouched, so a preference can never starve another phase.
    const before = S.G.preferredPhase;
    S.G.preferredPhase = proposal.preferredPhase;
    applied.preferredPhase = proposal.preferredPhase;
    await AiModel.recordApplied({
      junctionId,
      param: 'preferredPhase',
      before,
      after: proposal.preferredPhase,
      target: proposal.preferredPhase,
      decisionId,
    });
  }

  return { junctionId, accepted: true, proposal, applied, costUsd };
}
