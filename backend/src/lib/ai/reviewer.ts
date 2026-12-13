import { AiModel } from '../../models/ai.model';
import { InboxModel, type SuggestionRow } from '../../models/inbox.model';
import { ExperimentRunner, seedFrom, type VariantParams } from '../../engine/experimentRunner';
import { simServer } from '../../engine/simServer';
import { chat, ProviderError } from './provider';
import {
  boundsFromLimits,
  cooldownRemaining,
  DEFAULT_BOUNDS,
  effectiveRange,
  planSteps,
  safetyCheck,
  validateProposal,
  type AiPhaseProposal,
  type AiProposal,
  type Bounds,
} from './safety';
import {
  DEFAULT_LIMITS,
  mayApplyAutomatically,
  mayPropose,
  modelUsable,
  type Action,
  type Limits,
} from './agentConfig';
import { logger } from '../../config/logger';
import { text } from '../i18n/text';
import { KEYS } from '../i18n/keys/inbox';
import { phaseLabel, phaseParts } from '../i18n/phase';
import { detectLanguage } from '../i18n/language';
import { modeIsAdaptive, queueForPhase } from '../../engine/sim/controller';
import { TIMING_LIMITS } from '../../engine/sim/constants';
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
  /** The "widen a limit" request this review raised, if any. */
  widenRequestId?: string | null;
}

const SYSTEM_PROMPT = `You tune the parameters of a traffic signal controller.
You do NOT choose individual phases and you cannot add movements.

Reply with a JSON object and nothing else. Every field is optional:
  phases         a list of { "idx": <phase index>, "aiMinGreen": <s>, "aiMaxGreen": <s> }
                 — the range YOU will tune that phase's green inside
  preferredPhase index of the phase to favour next
  reasoning      one or two sentences an operator can read and challenge

The limits for each phase were set by people, and so were the fixed greens:
you may move your own range anywhere inside a phase's "effective" box — its
limits narrowed to your own bounds — and nowhere else. A phase whose effective
box is null is not yours to tune. If a phase needs a wider limit, say so in
your reasoning — a person decides.

Only suggest a change the data justifies. If nothing needs changing, reply
with an empty object.`;

/** What the mode means for the fields, so the model is not asked to guess. */
function modeNote(mode: Mode): string {
  return modeIsAdaptive(mode)
    ? '\nThis junction is under adaptive control, where the green comes from the measured flow: thru and left have no effect there, so do not propose them. Only minGreen, maxGreen and preferredPhase change anything.'
    : '';
}

/** The state the model is shown. Also stored, so a decision can be replayed. */
export function buildInputState(
  S: SimState,
  bounds: Bounds = DEFAULT_BOUNDS
): Record<string, unknown> {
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
    timing: { yellow: S.G.yellow, allred: S.G.allred },
    phases: S.J.phases.map((p, i) => {
      const box = effectiveRange(
        { minGreen: S.G.minGreens[i], maxGreen: S.G.maxGreens[i] },
        bounds
      );
      return {
        index: i,
        name: p.name,
        kind: p.dur,
        fixedGreen: S.G.greens[i],
        limits: [S.G.minGreens[i], S.G.maxGreens[i]],
        // The box the AI may tune inside: the limits, narrowed to its bounds.
        effective: box ? [box.min, box.max] : null,
        aiRange: [S.G.aiMin[i] ?? S.G.minGreens[i], S.G.aiMax[i] ?? S.G.maxGreens[i]],
      };
    }),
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

/** The name an applied AI range is recorded under, so an undo can find it. */
export function appliedParam(kind: 'aiMin' | 'aiMax', idx: number): string {
  return `${kind}:${idx}`;
}

/**
 * Applies one step of every AI range in a proposal, and records what it did so
 * the next sweep can take the next step.
 *
 * A change larger than `stepPct` is split into equal steps; only the first is
 * applied now, and the junction is then locked for `cooldownMin`. That is why
 * the approved demo shows 45 → 50 → 55 rather than 45 → 55.
 *
 * The limits people set are never touched here: `setControllerParam` refuses
 * a range that would leave them.
 */
async function applyRanges(
  S: SimState,
  proposal: AiProposal,
  limits: Limits,
  decisionId: string | null
): Promise<{ applied: AiProposal; refusal?: string }> {
  const applied: AiProposal = { phases: [] };

  for (const phase of proposal.phases ?? []) {
    const step: AiPhaseProposal = { idx: phase.idx };
    const before: Record<string, number> = {};

    for (const kind of ['aiMin', 'aiMax'] as const) {
      const target = kind === 'aiMin' ? phase.aiMinGreen : phase.aiMaxGreen;
      if (target === undefined) continue;
      const current =
        (kind === 'aiMin' ? S.G.aiMin[phase.idx] : S.G.aiMax[phase.idx]) ??
        (kind === 'aiMin' ? S.G.minGreens[phase.idx] : S.G.maxGreens[phase.idx]);
      const steps = planSteps(current, target, limits.stepPct);
      if (steps.length === 0) continue;
      const result = await simServer.setControllerParam(S.J.id, kind, steps[0], phase.idx);
      if (!result.ok) return { applied, refusal: result.reason };
      if (kind === 'aiMin') step.aiMinGreen = steps[0];
      else step.aiMaxGreen = steps[0];
      before[appliedParam(kind, phase.idx)] = current;
      await AiModel.recordApplied({
        junctionId: S.J.id,
        param: appliedParam(kind, phase.idx),
        before: current,
        after: steps[0],
        target,
        decisionId,
      });
    }
    if (step.aiMinGreen !== undefined || step.aiMaxGreen !== undefined) {
      applied.phases!.push(step);
    }
  }

  return { applied };
}

/** How long a sandbox comparison runs for, in simulated seconds. */
function reviewTestSeconds(): number {
  return Number(process.env.REVIEW_TEST_SECONDS ?? 900);
}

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

  if (S.ctl.mode === 'manual') {
    return noTest('a junction held in manual cannot be compared in the simulator');
  }
  // The sandbox has no AI layer, so an AI junction is compared as the adaptive
  // control it would run without one: the same junction, the same limits.
  const mode = S.ctl.mode === 'ai' ? 'actuated' : S.ctl.mode;
  if (!proposal.phases || proposal.phases.length === 0) {
    return noTest('a phase preference cannot be compared in the single-junction simulator');
  }

  const current: VariantParams = {
    greens: [...S.G.greens],
    minGreens: [...S.G.minGreens],
    maxGreens: [...S.G.maxGreens],
  };
  const proposedMin = [...S.G.minGreens];
  const proposedMax = [...S.G.maxGreens];
  for (const phase of proposal.phases) {
    // The sandbox has no AI layer, so an AI range is compared as the limits
    // the controller would use without one: the same box, narrowed.
    if (phase.aiMinGreen !== undefined) proposedMin[phase.idx] = phase.aiMinGreen;
    if (phase.aiMaxGreen !== undefined) proposedMax[phase.idx] = phase.aiMaxGreen;
  }
  const proposed: VariantParams = {
    greens: [...S.G.greens],
    minGreens: proposedMin,
    maxGreens: proposedMax,
  };

  try {
    const variant = await ExperimentRunner.runVariant({
      junctionId: S.J.id,
      name: `Review check: ${S.J.code}`,
      seed: seedFrom(`${S.J.id}:review`),
      durationS: reviewTestSeconds(),
      demand: S.G.demand,
      current: { mode, params: current },
      proposed: { mode, params: proposed },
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
  const action: Record<string, unknown> = {};
  if (proposal.phases && proposal.phases.length > 0) action.phases = proposal.phases;
  if (proposal.preferredPhase !== undefined) action.preferredPhase = proposal.preferredPhase;

  const change = [
    ...(proposal.phases ?? []).map(
      (phase) =>
        `P${phase.idx + 1} AI range ${phase.aiMinGreen ?? '–'}–${phase.aiMaxGreen ?? '–'} s`
    ),
    ...(proposal.preferredPhase !== undefined
      ? [`prefer phase ${proposal.preferredPhase + 1}`]
      : []),
  ].join(', ');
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
    key: `review:${S.J.id}:${(proposal.phases ?? []).map((phase) => phase.idx).join('+') || 'prefer'}`,
    kind: action.phases ? 'timing' : 'prefer',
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

/** The share of a phase's greens that have to reach its limit before the AI asks. */
export const WIDEN_SHARE = 0.8;
/** How long the AI leaves a phase alone after a person declines its request. */
export const WIDEN_COOLDOWN_HOURS = 24;
/** How much longer the AI asks for, over the limit it keeps hitting. */
const WIDEN_STEP = 10;

/**
 * Asks a person to widen a limit the AI keeps hitting.
 *
 * A phase that reaches its longest green in most cycles of the window, with a
 * queue still growing behind it, is a phase whose limit is tighter than its
 * traffic. The AI cannot change a limit, so it asks — and it never applies the
 * answer itself.
 */
async function askToWiden(
  S: SimState,
  limits: Limits,
  bounds: Bounds,
  allowed: boolean
): Promise<string | null> {
  if (!allowed || S.ctl.mode !== 'ai') return null;

  const declined = await InboxModel.listSuggestions([S.J.id], 50, ['rejected', 'dismissed']);
  const now = Date.now();

  for (const [idx] of S.J.phases.entries()) {
    const greens = S.ctl.greensByPhase[idx] ?? 0;
    if (greens < 4) continue;
    const share = (S.ctl.maxOutsByPhase[idx] ?? 0) / greens;
    if (share < WIDEN_SHARE) continue;

    // The queue behind that phase has to be growing, not merely standing.
    const queue = queueForPhase(S, idx);
    const rate = S.arrRate[S.J.phases[idx].moves[0]?.[0] ?? 0] ?? 0;
    if (queue <= 0 || rate <= 0) continue;

    const key = `widen:${S.J.id}:${idx}`;
    const recently = declined.find(
      (row) =>
        row.key === key &&
        now - new Date(row.decided_at ?? 0).getTime() < WIDEN_COOLDOWN_HOURS * 3_600_000
    );
    if (recently) continue;

    // A phase the AI does not tune is not one it can ask about, and widening
    // a limit the AI's own ceiling already sits below would change nothing.
    const box = effectiveRange(
      { minGreen: S.G.minGreens[idx], maxGreen: S.G.maxGreens[idx] },
      bounds
    );
    if (!box) continue;
    const from = S.G.maxGreens[idx];
    const to = Math.min(from + WIDEN_STEP, TIMING_LIMITS.range.max);
    if (to <= from) continue;
    const wider = effectiveRange({ minGreen: S.G.minGreens[idx], maxGreen: to }, bounds);
    if (!wider || wider.max <= box.max) continue;

    const action = { phases: [{ idx, maxGreen: to }] };
    const title = `Widen P${idx + 1}'s longest-green limit ${from} → ${to} s`;
    const why = [
      `P${idx + 1} ${phaseLabel(S.J.phases[idx], S.J.legNames)} reached its longest green in ${Math.round(share * 100)}% of the last ${greens} cycles`,
      `${queue} vehicles are queued on its approaches, and they are still arriving`,
      `The AI can tune inside the limit but never past it, so it is asking`,
    ];
    const { test, testReason } = await sandboxTest(S, {
      phases: [{ idx, aiMinGreen: wider.min, aiMaxGreen: wider.max }],
    });

    const suggestion = await InboxModel.upsertSuggestion({
      key,
      kind: 'timing',
      junctionIds: [S.J.id],
      title,
      titleI18n: text(KEYS.widen.title, title, { phase: idx + 1, from, to }),
      why,
      whyI18n: [
        text(KEYS.widen.whyShare, why[0], {
          phase: idx + 1,
          percent: Math.round(share * 100),
          cycles: greens,
          ...phaseParts(S.J.phases[idx], S.J.legNames),
        }),
        text(KEYS.widen.whyQueue, why[1], { queue }),
        text(KEYS.widen.whyAsks, why[2]),
      ],
      action,
      test,
      testReason,
      safety: safetyCheck(action, limits),
      confidence: 0.7,
      risk: 'medium',
      source: 'review',
      expiresAt: new Date(now + 6 * 3_600_000),
    });
    return suggestion.id;
  }
  return null;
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
  _adapter: ControllerAdapter
): Promise<ReviewOutcome> {
  const junctionId = S.J.id;
  const config = await AiModel.getConfig();
  const bounds = boundsFromLimits(config?.limits ?? DEFAULT_LIMITS);
  const inputState = buildInputState(S, bounds);
  const empty = { junctionId, accepted: false, applied: {}, costUsd: 0, widenRequestId: null };

  if (!config) return { ...empty, reason: 'AI layer not configured' };
  if (config.autonomy === 'off') return { ...empty, reason: 'AI autonomy is off' };
  if (!config.capabilities.review) return { ...empty, reason: 'AI review is disabled' };
  if (!modelUsable(config)) return { ...empty, reason: 'no model key' };
  if (config.junctionScope.length > 0 && !config.junctionScope.includes(junctionId)) {
    return { ...empty, reason: 'junction is outside the AI scope' };
  }

  // Asking a person for a wider limit needs no model: the evidence is the
  // controller's own window, so it happens whether or not a model answers.
  const widen = {
    widenRequestId: await askToWiden(S, config.limits, bounds, mayPropose(config, 'timing')),
  };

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
    return { ...empty, ...widen, reason: 'daily spend cap reached' };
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
    return { ...empty, ...widen, reason };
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
    return { ...empty, ...widen, reason: 'malformed response', costUsd };
  }

  const validation = validateProposal(parsed, S.J, {
    bounds,
    mode: S.ctl.mode,
    phaseLimits: S.J.phases.map((_, idx) => ({
      minGreen: S.G.minGreens[idx],
      maxGreen: S.G.maxGreens[idx],
    })),
  });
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
    return { ...empty, ...widen, reason: validation.reason, costUsd };
  }

  const model = validation.value;

  // A part whose action is switched off in AI control is not proposed at all:
  // no suggestion, no application, and the decision log says why.
  const mayTiming = mayPropose(config, 'timing');
  const mayPrefer = mayPropose(config, 'prefer');
  const proposal: AiProposal = {
    ...(mayTiming && model.phases?.length ? { phases: model.phases } : {}),
    ...(mayPrefer && model.preferredPhase !== undefined
      ? { preferredPhase: model.preferredPhase }
      : {}),
    ...(model.reasoning ? { reasoning: model.reasoning } : {}),
  };
  const dropped =
    ((model.phases?.length ?? 0) > 0 && !mayTiming) ||
    (model.preferredPhase !== undefined && !mayPrefer);

  // Which parts of this proposal the AI may apply on its own.
  const mayApply: Record<Action, boolean> = {
    timing: mayApplyAutomatically(config.autonomy, config.actionPolicy, 'timing'),
    prefer: mayApplyAutomatically(config.autonomy, config.actionPolicy, 'prefer'),
    wo: false,
    mode: false,
    wave: false,
    rule: false,
  };

  const wantsTiming = (proposal.phases?.length ?? 0) > 0;
  const wantsPrefer = proposal.preferredPhase !== undefined;
  const nothingToApply = !wantsTiming && !wantsPrefer;

  if (nothingToApply) {
    const decisionId = await AiModel.recordDecision({
      junctionId,
      inputState,
      proposed: model,
      applied: {},
      accepted: !dropped,
      rejectReason: dropped ? 'not proposed: policy off' : null,
      reasoning: proposal.reasoning ?? null,
      promptTokens,
      outputTokens,
      costUsd,
      costEstimated,
      costSource,
      latencyMs,
    });
    if (dropped) {
      return { ...empty, reason: 'not proposed: policy off', costUsd, decisionId, ...widen };
    }
    return { junctionId, accepted: true, proposal, applied: {}, costUsd, decisionId, ...widen };
  }

  if (!(wantsTiming && mayApply.timing) && !(wantsPrefer && mayApply.prefer)) {
    // Suggest only, or the policy for this action is not Auto: the proposal
    // waits in the Agent inbox for a person, and the decision log says so
    // rather than claiming a change that never happened.
    const suggestion = await raiseSuggestion(S, proposal, config.limits);
    const decisionId = await AiModel.recordDecision({
      junctionId,
      inputState,
      proposed: model,
      applied: {},
      accepted: false,
      rejectReason: dropped
        ? 'awaiting approval; part not proposed: policy off'
        : 'awaiting approval',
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
      ...widen,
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
    return { ...empty, proposal, reason: 'cooldown', costUsd, ...widen };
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
    const result = await applyRanges(S, proposal, config.limits, decisionId);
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
      return { ...empty, proposal, reason: result.refusal, ...widen };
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

  return { junctionId, accepted: true, proposal, applied, costUsd, ...widen };
}
