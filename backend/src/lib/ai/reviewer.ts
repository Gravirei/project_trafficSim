import { AiModel } from '../../models/ai.model';
import { chat, ProviderError } from './provider';
import {
  boundsFromLimits,
  cooldownRemaining,
  planSteps,
  validateProposal,
  type AiProposal,
} from './safety';
import { mayApplyAutomatically, modelUsable, type Action, type Limits } from './agentConfig';
import { logger } from '../../config/logger';
import type { ControllerAdapter } from '../../engine/controllerAdapter';
import type { SimState } from '../../engine/sim/types';

export interface ReviewOutcome {
  junctionId: string;
  accepted: boolean;
  reason?: string;
  proposal?: AiProposal;
  /** What was actually changed. Empty unless the AI was allowed to apply. */
  applied: AiProposal;
  costUsd: number;
  decisionId?: string;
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
      system: SYSTEM_PROMPT,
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

  const validation = validateProposal(parsed, S.J, boundsFromLimits(config.limits));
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
    // Suggest only, or the policy for this action is not Auto: the proposal is
    // recorded and nothing changes.
    await AiModel.recordDecision({
      junctionId,
      inputState,
      proposed: proposal,
      applied: {},
      accepted: true,
      rejectReason: 'proposed only: autonomy or policy does not allow this action to be applied',
      reasoning: proposal.reasoning ?? null,
      promptTokens,
      outputTokens,
      costUsd,
      costEstimated,
      costSource,
      latencyMs,
    });
    return { junctionId, accepted: false, proposal, applied: {}, costUsd, reason: 'proposed only' };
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
